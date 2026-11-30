// DNS latency: time from sending a query to port 53 until the reply reaches the
// socket. Other UDP traffic is ignored. Queries are matched by socket, because the
// reply arrives in softirq context where the current task is unrelated.
#include "vmlinux.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_tracing.h>
#include <bpf/bpf_core_read.h>
#include <bpf/bpf_endian.h>
#include "../common/maps.h"
#include "../common/dns_latency.h"

char LICENSE[] SEC("license") = "GPL";

#define DNS_PORT 53
#define AF_INET 2
#define STALE_QUERY_NS 10000000000ULL // resolvers give up well before 10 s

struct dns_query {
    __u64 start_ns;
    __u32 tgid;
    __u32 saddr;
    __u16 sport; // local port: tells a reused socket address from the original socket
};

// Keyed by socket. LRU, so unanswered queries cannot fill the map.
struct {
    __uint(type, BPF_MAP_TYPE_LRU_HASH);
    __uint(max_entries, 10240);
    __type(key, __u64);
    __type(value, struct dns_query);
} dns_start SEC(".maps");

SEC("kprobe/udp_sendmsg")
int BPF_KPROBE(dns_start_probe, struct sock *sk, struct msghdr *msg)
{
    // Connected sockets hold the peer port; unconnected ones pass it with the message.
    __u16 dport = BPF_CORE_READ(sk, __sk_common.skc_dport);
    if (dport == 0) {
        struct sockaddr_in *addr = BPF_CORE_READ(msg, msg_name);
        if (!addr)
            return 0;
        dport = BPF_CORE_READ(addr, sin_port);
    }
    if (dport != bpf_htons(DNS_PORT))
        return 0;

    __u64 key = (__u64)sk;
    __u64 now = bpf_ktime_get_ns();
    __u32 tgid = bpf_get_current_pid_tgid() >> 32;
    __u16 sport = BPF_CORE_READ(sk, __sk_common.skc_num);

    // A and AAAA lookups share a socket, and retries reuse it: keep the first send,
    // so the result is what the application waited for. A socket closed without a reply
    // leaves its entry behind, and the kernel may reuse its address, so check the owner.
    struct dns_query *pending = bpf_map_lookup_elem(&dns_start, &key);
    if (pending && pending->tgid == tgid && pending->sport == sport &&
        now - pending->start_ns < STALE_QUERY_NS)
        return 0;

    struct dns_query q = {
        .start_ns = now,
        .tgid = tgid,
        .sport = sport,
        .saddr = BPF_CORE_READ(sk, __sk_common.skc_rcv_saddr),
    };
    bpf_map_update_elem(&dns_start, &key, &q, BPF_ANY);
    return 0;
}

// A datagram has been queued to a socket: the moment the reply arrives, independent
// of when the application reads it.
SEC("kprobe/__udp_enqueue_schedule_skb")
int BPF_KPROBE(dns_end_probe, struct sock *sk, struct sk_buff *skb)
{
    __u64 key = (__u64)sk;
    struct dns_query *q = bpf_map_lookup_elem(&dns_start, &key);
    if (!q)
        return 0;

    __u64 now = bpf_ktime_get_ns();
    __u64 latency = now - q->start_ns;
    __u32 tgid = q->tgid;
    __u32 saddr = q->saddr;
    __u16 sport = q->sport;
    bpf_map_delete_elem(&dns_start, &key);

    if (latency > STALE_QUERY_NS || sport != BPF_CORE_READ(sk, __sk_common.skc_num))
        return 0;

    // Unconnected sockets have no local address, so take it from the reply.
    if (saddr == 0 && BPF_CORE_READ(sk, __sk_common.skc_family) == AF_INET) {
        unsigned char *head = BPF_CORE_READ(skb, head);
        __u16 nh = BPF_CORE_READ(skb, network_header);
        struct iphdr *ip = (struct iphdr *)(head + nh);
        saddr = BPF_CORE_READ(ip, daddr);
    }

    struct dns_event *e = bpf_ringbuf_reserve(&dns_events, sizeof(struct dns_event), 0);
    if (!e)
        return 0;

    e->timestamp_ns = now;
    e->pid = tgid;
    e->saddr = saddr;
    e->latency_ns = latency > 0xffffffffULL ? 0xffffffff : (__u32)latency;
    __builtin_memset(e->domain, 0, sizeof(e->domain));
    bpf_ringbuf_submit(e, 0);
    return 0;
}

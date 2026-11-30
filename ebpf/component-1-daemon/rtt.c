// TCP connection latency: time from connect() until the handshake completes.
// Connections are matched by socket. Addresses are not set when connect() starts and
// the handshake finishes in softirq context, so neither they nor the PID can be a key.
#include "vmlinux.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_tracing.h>
#include <bpf/bpf_core_read.h>

char LICENSE[] SEC("license") = "GPL";

#define MAX_RTT_NS 60000000000ULL

struct rtt_event {
    __u32 pid;
    __u32 saddr;
    __u32 daddr;
    __u32 _pad; // rtt_ns is 8-byte aligned, so it starts at offset 16
    __u64 rtt_ns;
};

struct {
    __uint(type, BPF_MAP_TYPE_RINGBUF);
    __uint(max_entries, 1 << 24); // 16MB
} rtt_events SEC(".maps");

struct connect_info {
    __u64 start_ns;
    __u32 tgid;
};

// Keyed by socket. LRU, so connections that never complete cannot fill the map.
struct {
    __uint(type, BPF_MAP_TYPE_LRU_HASH);
    __uint(max_entries, 10240);
    __type(key, __u64);
    __type(value, struct connect_info);
} tcp_connect_start SEC(".maps");

SEC("kprobe/tcp_v4_connect")
int BPF_KPROBE(tcp_v4_connect_probe, struct sock *sk)
{
    __u64 key = (__u64)sk;
    struct connect_info info = {
        .start_ns = bpf_ktime_get_ns(),
        .tgid = bpf_get_current_pid_tgid() >> 32,
    };
    bpf_map_update_elem(&tcp_connect_start, &key, &info, BPF_ANY);
    return 0;
}

SEC("kprobe/tcp_finish_connect")
int BPF_KPROBE(tcp_finish_connect_probe, struct sock *sk)
{
    __u64 key = (__u64)sk;
    struct connect_info *info = bpf_map_lookup_elem(&tcp_connect_start, &key);
    if (!info)
        return 0;

    __u64 rtt_ns = bpf_ktime_get_ns() - info->start_ns;
    __u32 tgid = info->tgid;
    bpf_map_delete_elem(&tcp_connect_start, &key);

    if (rtt_ns > MAX_RTT_NS)
        return 0;

    struct rtt_event *e = bpf_ringbuf_reserve(&rtt_events, sizeof(struct rtt_event), 0);
    if (!e)
        return 0;

    e->pid = tgid;
    e->saddr = BPF_CORE_READ(sk, __sk_common.skc_rcv_saddr);
    e->daddr = BPF_CORE_READ(sk, __sk_common.skc_daddr);
    e->_pad = 0;
    e->rtt_ns = rtt_ns;
    bpf_ringbuf_submit(e, 0);
    return 0;
}

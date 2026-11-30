/**
 * Session telemetry history.
 *
 * The daemon streams snapshots of cumulative counters and has no history endpoint, so the
 * UI keeps a rolling window per node and derives rates (per second) and interval averages
 * from consecutive snapshots.
 */
import { useSyncExternalStore } from 'react';
import { RecentPodTracker, type RecentPodMetrics } from './recentPodMetrics';

export interface Sample {
    t: number;
    cpu: number | null;
    mem: number | null;
    load1: number | null;
    load5: number | null;
    load15: number | null;
    dnsAvg: number | null; // us, over the interval (null when there were no queries)
    dnsLast: number | null; // us
    dnsRate: number | null; // queries/s
    srtt: number | null; // us
    minRtt: number | null; // us
    tcpRate: number | null; // events/s
    retransRate: number | null; // /s
    lossRate: number | null; // /s
    readBps: number | null;
    writeBps: number | null;
    readIops: number | null;
    writeIops: number | null;
    queue: number | null;
    rqAvg: number | null; // us
    rqP50: number | null;
    rqP95: number | null;
    rqP99: number | null;
    starvationRate: number | null; // /s
}

export type SeriesKey = Exclude<keyof Sample, 't'>;

/** uint64 max: the daemon's "no minimum recorded yet" marker. */
const UNSET = 1e18;
const MAX_SAMPLES = 1200;

interface NodeHistory {
    key: string;
    samples: Sample[];
    raw: any;
    prev: { t: number; raw: any } | null;
}

const nodes = new Map<string, NodeHistory>();
const recentPods = new RecentPodTracker();
const listeners = new Set<() => void>();
let version = 0;
let lastMessageAt = 0;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

/** Finite, real measurement or null. */
export function num(v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) && v < UNSET ? v : null;
}

function rate(cur: any, prev: any, dt: number): number | null {
    const a = num(cur);
    const b = num(prev);
    if (a === null || b === null || dt <= 0) return null;
    const d = a - b;
    return d < 0 ? null : d / dt; // negative: the daemon restarted and its counters reset
}

/** Daemon clock when available: arrival times are skewed by the initial replay. */
function seconds(raw: any, fallback: number): number {
    const v = Date.parse(raw?.timestamp ?? '');
    return (Number.isFinite(v) ? v : fallback) / 1000;
}

function buildSample(t: number, raw: any, prev: { t: number; raw: any } | null): Sample {
    const n = raw?.node ?? {};
    const p = prev?.raw?.node ?? {};
    const dt = prev ? seconds(raw, t) - seconds(prev.raw, prev.t) : 0;
    const sys = n.node_system ?? {};
    const dns = n.dns_latency ?? {};
    const tcp = n.tcp_metrics ?? {};
    const io = n.disk_io ?? {};
    const rq = n.sched_latency ?? {};
    const pd = p.dns_latency ?? {};
    const pt = p.tcp_metrics ?? {};
    const pio = p.disk_io ?? {};
    const prq = p.sched_latency ?? {};

    let dnsAvg: number | null = null;
    const dEvents = (num(dns.total_events) ?? 0) - (num(pd.total_events) ?? 0);
    const dNs = (num(dns.total_latency_ns) ?? 0) - (num(pd.total_latency_ns) ?? 0);
    if (prev && dEvents > 0 && dNs >= 0) dnsAvg = dNs / dEvents / 1000;

    const dnsLast = num(dns.last_latency_ns);
    return {
        t,
        cpu: num(sys.cpu_usage_percent),
        mem: num(sys.memory_usage_percent),
        load1: num(sys.load_avg_1min),
        load5: num(sys.load_avg_5min),
        load15: num(sys.load_avg_15min),
        dnsAvg,
        dnsLast: dnsLast === null ? null : dnsLast / 1000,
        dnsRate: rate(dns.total_events, pd.total_events, dt),
        srtt: num(tcp.last_srtt_us),
        minRtt: num(tcp.last_min_rtt_us),
        tcpRate: rate(tcp.total_events, pt.total_events, dt),
        retransRate: rate(tcp.retransmissions, pt.retransmissions, dt),
        lossRate: rate(tcp.packet_loss, pt.packet_loss, dt),
        readBps: rate(io.total_read_bytes, pio.total_read_bytes, dt),
        writeBps: rate(io.total_write_bytes, pio.total_write_bytes, dt),
        readIops: rate(io.total_reads, pio.total_reads, dt),
        writeIops: rate(io.total_writes, pio.total_writes, dt),
        queue: num(io.current_queue_depth),
        rqAvg: num(rq.avg_runqueue_latency_us),
        rqP50: num(rq.p50_runqueue_latency_us),
        rqP95: num(rq.p95_runqueue_latency_us),
        rqP99: num(rq.p99_runqueue_latency_us),
        starvationRate: rate(rq.cpu_starvation_count, prq.cpu_starvation_count, dt),
    };
}

function ingest(key: string, raw: any) {
    if (!raw) return;
    const t = Date.now();
    let h = nodes.get(key);
    if (!h) {
        h = { key, samples: [], raw, prev: null };
        nodes.set(key, h);
    }
    h.raw = raw;
    // The daemon may resend an unchanged snapshot; a sample needs a new one.
    if (h.prev && (h.prev.raw?.timestamp === raw.timestamp || t - h.prev.t < 900)) return;
    h.samples = [...h.samples.slice(-(MAX_SAMPLES - 1)), buildSample(t, raw, h.prev)];
    h.prev = { t, raw };
    recentPods.record(raw.node_name || key, raw.pods, t);
}

/** Recent (about 15 s) pod metrics, as measured by the node the pod runs on. */
export function getPodRecent(nodeName: string, podKey: string): RecentPodMetrics {
    return recentPods.get(nodeName, podKey, Date.now());
}

export function recordClusterMessage(message: any) {
    if (message?.type === 'snapshot' && message.nodes) {
        Object.entries(message.nodes).forEach(([k, v]) => ingest(k, v));
    } else if (message?.type === 'node_update' && message.node && message.metrics) {
        ingest(message.node, message.metrics);
    } else {
        return;
    }
    lastMessageAt = Date.now();
    if (!notifyTimer) {
        notifyTimer = setTimeout(() => {
            notifyTimer = null;
            version++;
            listeners.forEach((l) => l());
        }, 400);
    }
}

function subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l) as unknown as void;
}

/** Re-renders when new telemetry arrives. */
export function useTelemetryVersion(): number {
    return useSyncExternalStore(subscribe, () => version);
}

export function getLastMessageAt() {
    return lastMessageAt;
}

export function getSamples(key: string | null | undefined): Sample[] {
    return (key && nodes.get(key)?.samples) || [];
}

export interface NodeSnapshot {
    key: string;
    name: string;
    ip: string;
    raw: any;
    samples: Sample[];
}

export function getNodeSnapshots(): NodeSnapshot[] {
    return [...nodes.values()]
        .map((h) => ({
            key: h.key,
            name: h.raw?.node_name || h.key,
            ip: h.raw?.node_ip || '',
            raw: h.raw,
            samples: h.samples,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** Raw eBPF metrics for one pod, taken from whichever node reports the most events for it. */
export function getPodRaw(podKey: string): any | null {
    let best: any = null;
    let bestEvents = -1;
    nodes.forEach((h) => {
        const pod = h.raw?.pods?.[podKey];
        if (!pod) return;
        const events =
            (pod.dns_latency?.total_events || 0) +
            (pod.tcp_metrics?.total_events || 0) +
            (pod.disk_io?.total_io_operations || 0);
        if (events > bestEvents) {
            best = pod;
            bestEvents = events;
        }
    });
    return best;
}

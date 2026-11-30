// The daemon reports counters accumulated since it started. The topology needs
// the current state, so recent values are derived from counter differences.

export type PodHealth = 'good' | 'warning' | 'critical';

export interface RecentPodMetrics {
    dnsLatencyUs: number;
    retransmissions: number;
    packetLoss: number;
}

interface Sample {
    time: number;
    dnsEvents: number;
    dnsTotalNs: number;
    retransmissions: number;
    packetLoss: number;
}

interface PodState {
    samples: Sample[];
    dnsLatencyUs: number;
    dnsUpdatedAt: number;
}

export const RECENT_WINDOW_MS = 15_000;
// Keep the last DNS value for a while when no queries complete: a blocked
// resolver produces no events and must not look healthy straight away.
export const DNS_HOLD_MS = 60_000;

const EMPTY: RecentPodMetrics = { dnsLatencyUs: 0, retransmissions: 0, packetLoss: 0 };

export class RecentPodTracker {
    private pods = new Map<string, PodState>();

    private static key(node: string, podKey: string) {
        return `${node}|${podKey}`;
    }

    /** Records one metrics update for every pod reported by a node. */
    record(node: string, pods: Record<string, any> | undefined, now: number) {
        const prefix = RecentPodTracker.key(node, '');
        const present = pods || {};
        for (const key of [...this.pods.keys()]) {
            if (key.startsWith(prefix) && !(key.slice(prefix.length) in present)) this.pods.delete(key);
        }

        Object.entries(present).forEach(([podKey, data]) => {
            const dns = data?.dns_latency;
            const tcp = data?.tcp_metrics;
            const sample: Sample = {
                time: now,
                dnsEvents: dns?.total_events || 0,
                dnsTotalNs: dns?.total_latency_ns || 0,
                retransmissions: tcp?.retransmissions || 0,
                packetLoss: tcp?.packet_loss || 0,
            };

            const key = RecentPodTracker.key(node, podKey);
            let state = this.pods.get(key);
            const last = state?.samples[state.samples.length - 1];
            const counterReset = !!last && (
                sample.dnsEvents < last.dnsEvents ||
                sample.dnsTotalNs < last.dnsTotalNs ||
                sample.retransmissions < last.retransmissions ||
                sample.packetLoss < last.packetLoss
            );

            if (!state || counterReset) {
                // No earlier sample to compare with: start from the lifetime average.
                state = {
                    samples: [sample],
                    dnsLatencyUs: sample.dnsEvents > 0 ? sample.dnsTotalNs / sample.dnsEvents / 1000 : 0,
                    dnsUpdatedAt: now,
                };
                this.pods.set(key, state);
                return;
            }

            state.samples.push(sample);
            // Keep one sample at or beyond the window edge as the baseline.
            while (state.samples.length > 2 && now - state.samples[1].time >= RECENT_WINDOW_MS) {
                state.samples.shift();
            }

            const base = state.samples[0];
            const events = sample.dnsEvents - base.dnsEvents;
            if (events > 0) {
                state.dnsLatencyUs = (sample.dnsTotalNs - base.dnsTotalNs) / events / 1000;
                state.dnsUpdatedAt = now;
            }
        });
    }

    get(node: string, podKey: string, now: number): RecentPodMetrics {
        const state = this.pods.get(RecentPodTracker.key(node, podKey));
        if (!state) return EMPTY;
        const base = state.samples[0];
        const last = state.samples[state.samples.length - 1];
        return {
            dnsLatencyUs: now - state.dnsUpdatedAt <= DNS_HOLD_MS ? state.dnsLatencyUs : 0,
            retransmissions: last.retransmissions - base.retransmissions,
            packetLoss: last.packetLoss - base.packetLoss,
        };
    }
}

export function podHealth(m: RecentPodMetrics, dnsCriticalUs = 10000, dnsWarningUs = 5000): PodHealth {
    if (m.dnsLatencyUs > dnsCriticalUs || m.retransmissions > 5 || m.packetLoss > 3) return 'critical';
    if (m.dnsLatencyUs > dnsWarningUs || m.retransmissions > 1 || m.packetLoss > 1) return 'warning';
    return 'good';
}

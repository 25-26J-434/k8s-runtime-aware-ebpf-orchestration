// Routing policies store latency in microseconds. People enter and read milliseconds.
const US_PER_MS = 1000;

export const ROUTING_METRICS = [
    { key: 'rtt', label: 'Network RTT' },
    { key: 'dns_latency', label: 'DNS latency' },
    { key: 'disk_io', label: 'Disk I/O latency' },
] as const;

const ALIASES: Record<string, string> = { rtt_us: 'rtt', dns_us: 'dns_latency', dns: 'dns_latency' };

export function routingMetricKey(metric?: string): string {
    const m = (metric ?? '').toLowerCase();
    return ALIASES[m] ?? m;
}

export function routingMetricLabel(metric?: string): string {
    const key = routingMetricKey(metric);
    return ROUTING_METRICS.find((m) => m.key === key)?.label ?? (metric || '—');
}

export const thresholdToMs = (us: unknown): string => (us === undefined || us === null || us === '' ? '' : String(Number(us) / US_PER_MS));
export const thresholdFromMs = (ms: unknown): number | undefined => {
    const v = Number(ms);
    return ms === '' || ms === undefined || ms === null || !Number.isFinite(v) ? undefined : Math.round(v * US_PER_MS);
};

export interface RoutingStatus {
    last_avg_value?: number; last_violation?: boolean; last_decision?: string; last_target?: string;
    last_applied_at?: string; last_expired_at?: string; last_evaluated_at?: string;
}

/** Whether a policy's redirect is in place now. */
export function redirectActive(s?: RoutingStatus): boolean {
    if (!s?.last_applied_at) return false;
    return !s.last_expired_at || Date.parse(s.last_applied_at) > Date.parse(s.last_expired_at);
}

export interface RoutingChange { policy: any; kind: 'rerouted' | 'restored' }

/** Redirects applied or ended since the last poll. The first poll is only a baseline. */
export function newRoutingChanges(seen: Map<string, string> | null, policies: any[]): { seen: Map<string, string>; fresh: RoutingChange[] } {
    const next = new Map<string, string>();
    const fresh: RoutingChange[] = [];
    policies.forEach((p) => {
        const s: RoutingStatus = p.status ?? {};
        const now = `${s.last_applied_at ?? ''}|${s.last_expired_at ?? ''}`;
        next.set(p.policy_name, now);
        const before = seen?.get(p.policy_name);
        if (!seen || before === now) return;
        const [applied] = (before ?? '|').split('|');
        if (s.last_applied_at && s.last_applied_at !== applied) fresh.push({ policy: p, kind: 'rerouted' });
        else if (s.last_applied_at && s.last_expired_at && !redirectActive(s)) fresh.push({ policy: p, kind: 'restored' });
    });
    return { seen: next, fresh };
}

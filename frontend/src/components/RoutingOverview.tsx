import { StatTile } from './ui';
import { fmtInt } from '../lib/format';

export interface PolicyView { status: string; metric: string; entry: string; namespace: string }

export function RoutingOverview({ policies, services }: { policies: PolicyView[]; services?: number }) {
    const count = (key: 'metric' | 'status') => {
        const m = new Map<string, number>();
        policies.forEach((p) => m.set(p[key], (m.get(p[key]) ?? 0) + 1));
        return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    };
    const metrics = count('metric');
    return (
        <div className="ke-grid" style={{ marginBottom: 12 }}>
            <StatTile span={3} label="Policies" value={policies.length} format={fmtInt} sub={count('status').map(([k, v]) => `${v} ${k}`).join(', ') || 'None configured'} />
            <StatTile span={3} label="Metrics monitored" value={metrics.length} format={fmtInt} sub={metrics.map(([k]) => k).join(', ') || 'No policies yet'} />
            <StatTile span={3} label="Entry services" value={new Set(policies.map((p) => `${p.namespace}/${p.entry}`)).size} format={fmtInt} sub="Covered by a policy" />
            <StatTile span={3} label="Cluster services" value={services ?? null} format={fmtInt} sub="Available as entry or target" />
        </div>
    );
}

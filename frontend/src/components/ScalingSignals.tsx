import { useMemo, useState } from 'react';
import type { DeploymentInfo, LatestMetric, MetricType, ScalingRule } from '../types/scaling';
import { BarList, Panel, Pill } from './ui';
import { STATUS } from './ui/palette';
import { fmtInt, fmtNs } from '../lib/format';

interface Props { rules: ScalingRule[]; deployments: Record<string, DeploymentInfo>; latestMetrics: Record<string, LatestMetric> }

const METRICS: { key: MetricType; label: string }[] = [
    { key: 'dns_latency', label: 'DNS latency' }, { key: 'rtt', label: 'RTT' }, { key: 'tcp_retrans', label: 'TCP retransmissions' },
    { key: 'disk_read_latency', label: 'Disk read latency' }, { key: 'disk_write_latency', label: 'Disk write latency' },
];
/** Scaling metrics are nanoseconds, except retransmissions. */
const fmt = (m: MetricType) => (v: number) => (m === 'tcp_retrans' ? fmtInt(v) : fmtNs(v));

export function ScalingSignals({ rules, deployments, latestMetrics }: Props) {
    const [metric, setMetric] = useState<MetricType>('dns_latency');
    const items = useMemo(() => Object.values(latestMetrics)
        .filter((m) => m.metric === metric && m.value > 0)
        .sort((a, b) => b.value - a.value).slice(0, 8)
        .map((m) => ({ key: `${m.namespace}/${m.deployment}`, label: m.deployment, sub: m.namespace, value: m.value })), [latestMetrics, metric]);
    const replicas = useMemo(() => Object.values(deployments).sort((a, b) => b.replicas - a.replicas).slice(0, 8), [deployments]);
    const maxReplicas = Math.max(1, ...replicas.map((d) => d.replicas));
    const live = rules.map((r) => ({ r, v: latestMetrics[`${r.namespace}/${r.deployment}/${r.metric}`]?.value ?? r.lastValue }));

    return (
        <div className="ke-grid">
            <Panel title="Live signals by deployment" hint="Log scale" span={rules.length ? 4 : 7} actions={
                <select className="ke-select" value={metric} onChange={(e) => setMetric(e.target.value as MetricType)} aria-label="Signal">
                    {METRICS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                </select>}>
                <BarList items={items} format={fmt(metric)} log empty="No deployment reports this signal on the selected node" />
            </Panel>
            {rules.length > 0 && (
                <Panel title="Signal against threshold" span={4}>
                    <ul className="ke-bars">
                        {live.map(({ r, v }) => {
                            const value = v ?? null;
                            const firing = value !== null && r.threshold > 0 && (r.operator === '>' ? value > r.threshold : value < r.threshold);
                            const frac = value === null || !r.threshold ? 0 : Math.min(1, value / (r.threshold * 1.5));
                            return (
                                <li key={r._id}>
                                    <div className="ke-bar-top">
                                        <span className="ke-bar-label">{r.deployment}<em>{r.metric} {r.operator} {fmt(r.metric)(r.threshold)}</em></span>
                                        <Pill status={!r.enabled ? 'idle' : value === null ? 'idle' : firing ? 'warning' : 'good'}>{!r.enabled ? 'Disabled' : value === null ? 'No data' : firing ? 'Triggered' : 'Within limit'}</Pill>
                                    </div>
                                    <div className="ke-bar-track" style={{ position: 'relative' }}>
                                        <div className="ke-bar-fill" style={{ width: `${frac * 100}%`, background: firing ? STATUS.warning : 'var(--ke-bar)' }} />
                                        <span style={{ position: 'absolute', left: '66.6%', top: 0, bottom: 0, width: 2, background: 'var(--ke-text)' }} title="Threshold" />
                                    </div>
                                    <div className="ke-muted">Now {value === null ? '—' : fmt(r.metric)(value)}</div>
                                </li>
                            );
                        })}
                    </ul>
                </Panel>
            )}
            <Panel title="Deployment replicas" hint="Available of desired" span={rules.length ? 4 : 5}>
                {replicas.length === 0 ? <div className="ke-empty">No deployments found on this node.</div> : (
                    <ul className="ke-bars">
                        {replicas.map((d) => {
                            const ok = d.availableReplicas === undefined || d.availableReplicas >= d.replicas;
                            return (
                                <li key={`${d.namespace}/${d.name}`}>
                                    <div className="ke-bar-top"><span className="ke-bar-label">{d.name}<em>{d.namespace}</em></span>
                                        <span className="ke-bar-value"><i className="ke-dot" style={{ background: ok ? STATUS.good : STATUS.warning }} title={ok ? 'All available' : 'Some replicas are unavailable'} />{d.availableReplicas === undefined ? d.replicas : `${d.availableReplicas} of ${d.replicas}`}</span></div>
                                    <div className="ke-bar-track"><div className="ke-bar-fill" style={{ width: `${(d.replicas / maxReplicas) * 100}%`, background: 'var(--ke-bar)' }} /></div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Panel>
        </div>
    );
}

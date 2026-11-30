import { useEffect, useMemo, useRef, useState } from 'react';
import type { DeploymentInfo, LatestMetric, MetricType, ScalingRule } from '../types/scaling';
import { BarList, Panel, Pill } from './ui';
import { STATUS } from './ui/palette';
import { RuleTimeline } from './RuleTimeline';
import { fmtInt, fmtNs } from '../lib/format';
import { getScalingPoints, recordScalingPoint, scalingEvents } from '../lib/scalingHistory';

interface Props { rules: ScalingRule[]; deployments: Record<string, DeploymentInfo>; latestMetrics: Record<string, LatestMetric>; selectedId: string | null; onSelect: (id: string) => void }

const METRICS: { key: MetricType; label: string }[] = [
    { key: 'dns_latency', label: 'DNS latency' }, { key: 'rtt', label: 'RTT' }, { key: 'tcp_retrans', label: 'TCP retransmissions' },
    { key: 'disk_read_latency', label: 'Disk read latency' }, { key: 'disk_write_latency', label: 'Disk write latency' },
];
/** Scaling metrics are nanoseconds, except retransmissions. */
const fmt = (m: MetricType) => (v: number) => (m === 'tcp_retrans' ? fmtInt(v) : fmtNs(v));

const fires = (r: ScalingRule, v: number | null) => v !== null && r.threshold > 0 && (r.operator === '>' ? v > r.threshold : v < r.threshold);
/** Scaling down is routine, so meeting its condition is not a warning. */
const alarms = (r: ScalingRule, v: number | null) => r.action !== 'scale_down' && fires(r, v);
export const formatScalingValue = (m: MetricType, v: number) => fmt(m)(v);
export const scalingMetricLabel = (m: MetricType) => METRICS.find((x) => x.key === m)?.label ?? m;

export function ScalingSignals({ rules, deployments, latestMetrics, selectedId, onSelect }: Props) {
    const [metric, setMetric] = useState<MetricType>('dns_latency');
    const [, setTick] = useState(0);
    const recorded = useRef<unknown>(null);

    useEffect(() => {
        if (recorded.current === latestMetrics) return;
        recorded.current = latestMetrics;
        const t = Date.now();
        rules.forEach((r) => {
            const id = `${r.namespace}/${r.deployment}`;
            const value = latestMetrics[`${id}/${r.metric}`]?.value ?? null;
            const replicas = deployments[id]?.replicas ?? null;
            if (value !== null || replicas !== null) recordScalingPoint(`${id}/${r.metric}`, { t, value, replicas });
        });
        setTick((n) => n + 1);
    }, [latestMetrics, deployments, rules]);

    const limits = useMemo(() => new Map(rules.filter((r) => r.enabled && r.action !== 'scale_down').map((r) => [`${r.namespace}/${r.deployment}/${r.metric}`, r])), [rules]);
    const items = useMemo(() => Object.values(latestMetrics)
        .filter((m) => m.metric === metric)
        .sort((a, b) => b.value - a.value).slice(0, 8)
        .map((m) => {
            const rule = limits.get(`${m.namespace}/${m.deployment}/${metric}`);
            const hot = rule ? alarms(rule, m.value) : false;
            return {
                key: `${m.namespace}/${m.deployment}`, label: m.deployment, sub: m.namespace, value: m.value,
                color: hot ? STATUS.warning : undefined, status: hot ? ('warning' as const) : undefined,
            };
        }), [latestMetrics, metric, limits]);
    const reported = useMemo(() => new Set(Object.values(latestMetrics).map((m) => m.metric)), [latestMetrics]);
    const replicas = useMemo(() => Object.values(deployments).sort((a, b) => b.replicas - a.replicas).slice(0, 10), [deployments]);

    const active = rules.find((r) => r._id === selectedId) ?? rules[0];
    const activeKey = active ? `${active.namespace}/${active.deployment}/${active.metric}` : '';
    const points = getScalingPoints(activeKey);
    const value = active ? latestMetrics[activeKey]?.value ?? null : null;
    const firing = active ? active.enabled && alarms(active, value) : false;
    const met = active ? active.enabled && fires(active, value) : false;
    const events = scalingEvents(points);
    const dep = active ? deployments[`${active.namespace}/${active.deployment}`] : undefined;

    return (
        <div className="ke-grid">
            {active && (
                <Panel className={firing ? 'ke-rt-panel firing' : 'ke-rt-panel'} title={`${scalingMetricLabel(active.metric)} and scaling`} hint={`${active.namespace}/${active.deployment}`} span={8} actions={rules.length > 1 ? (
                    <select className="ke-select" value={active._id} onChange={(e) => onSelect(e.target.value)} aria-label="Rule">
                        {rules.map((r) => <option key={r._id} value={r._id}>{r.deployment} · {scalingMetricLabel(r.metric)}{r.action === 'scale_down' ? ' · scale down' : ''}</option>)}
                    </select>) : undefined}>
                    <div className="ke-rt-head">
                        <div><span>Now</span><b className={firing ? 'hot' : ''}>{value === null ? '—' : fmt(active.metric)(value)}</b></div>
                        <div><span>Threshold</span><b>{active.operator} {fmt(active.metric)(active.threshold)}</b></div>
                        <div><span>Replicas</span><b>{events.length > 0 && dep && dep.replicas !== events[0].from && <em>{events[0].from} → </em>}{dep ? dep.replicas : '—'}</b></div>
                        <Pill status={!active.enabled || value === null ? 'idle' : firing ? 'warning' : 'good'}>{!active.enabled ? 'Disabled' : value === null ? 'No data' : firing ? 'Triggered' : met ? 'Scaling down' : 'Within limit'}</Pill>
                    </div>
                    <RuleTimeline calm={active.action === 'scale_down'} points={points} threshold={active.threshold} above={active.operator === '>'} format={fmt(active.metric)} name={active.deployment} />
                </Panel>
            )}
            <Panel title="Deployment replicas" hint="One square per pod" span={active ? 4 : 5}>
                {replicas.length === 0 ? <div className="ke-empty">No deployments found on this node.</div> : (
                    <ul className="ke-pods">
                        {replicas.map((d) => {
                            const up = d.availableReplicas ?? 0;
                            return (
                                <li key={`${d.namespace}/${d.name}`} className={active && d.namespace === active.namespace && d.name === active.deployment ? 'sel' : ''}>
                                    <span className="ke-bar-label">{d.name}<em>{d.namespace}</em></span>
                                    <span className="ke-pods-units" role="img" aria-label={`${up} of ${d.replicas} available`}>
                                        {Array.from({ length: Math.min(d.replicas, 8) }, (_, i) => <i key={i} className={i < up ? 'up' : 'wait'} />)}
                                        {d.replicas > 8 && <em>+{d.replicas - 8}</em>}
                                    </span>
                                    <span className="ke-bar-value">{up} of {d.replicas}</span>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Panel>
            <Panel title="Live signals by deployment" span={active ? 12 : 7} className="ke-bars-2" actions={
                <select className="ke-select" value={metric} onChange={(e) => setMetric(e.target.value as MetricType)} aria-label="Signal">
                    {METRICS.map((m) => <option key={m.key} value={m.key} disabled={!reported.has(m.key) && m.key !== metric}>{m.label}{reported.has(m.key) ? '' : ' (no data)'}</option>)}
                </select>}>
                <BarList items={items} format={fmt(metric)} empty="No deployment on the selected node has recent data for this signal" />
            </Panel>
        </div>
    );
}

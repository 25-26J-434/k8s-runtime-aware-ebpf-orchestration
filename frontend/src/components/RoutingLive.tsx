import { useEffect, useRef, useState } from 'react';
import { Panel, Pill } from './ui';
import { RuleTimeline } from './RuleTimeline';
import { fmtUs } from '../lib/format';
import { getScalingPoints, recordScalingPoint } from '../lib/scalingHistory';
import { redirectActive, routingMetricLabel, type RoutingStatus } from '../lib/routingUnits';

const FRESH_MS = 20_000;

const selectorName = (p: any) => String(p.action?.backend_selector ?? '').split('=').pop() || 'Target';

/** Caller, original service and backup, with the route in use animated. */
function RouteFlow({ caller, primary, backup, active, hot }: { caller: string; primary: string; backup: string; active: boolean; hot: boolean }) {
    const W = 420;
    const H = 250;
    const box = (x: number, y: number, label: string, sub: string, color: string, on: boolean) => (
        <g opacity={on ? 1 : 0.45}>
            <rect x={x} y={y} width="140" height="66" rx="10" fill="var(--ke-panel-2)" stroke={color} strokeWidth={on ? 2 : 1.2} />
            <text x={x + 70} y={y + 30} textAnchor="middle" className="ke-rf-name">{label.length > 16 ? `${label.slice(0, 15)}…` : label}</text>
            <text x={x + 70} y={y + 50} textAnchor="middle" className="ke-rf-sub">{sub}</text>
        </g>
    );
    const top = 'M150 125 C 200 125, 200 53, 262 53';
    const bottom = 'M150 125 C 200 125, 200 197, 262 197';
    const path = active ? bottom : top;
    const color = active ? 'var(--ke-bar)' : hot ? 'var(--ke-warn)' : 'var(--ke-bar)';
    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="ke-rf" role="img" aria-label={`${caller} is sent to ${active ? backup : primary}`}>
            <path d={top} className="ke-rf-path" />
            <path d={bottom} className="ke-rf-path" />
            <path d={path} className="ke-rf-path on" stroke={color} />
            {[0, 1, 2].map((i) => (
                <circle key={`${path}-${i}`} r="4.5" fill={color}>
                    <animateMotion dur={hot && !active ? '3.6s' : '1.5s'} begin={`${i * (hot && !active ? 1.2 : 0.5)}s`} repeatCount="indefinite" path={path} />
                </circle>
            ))}
            {box(8, 92, caller, 'caller', 'var(--ke-line-2)', true)}
            {box(268, 20, primary, active ? 'bypassed' : hot ? 'slow' : 'in use', hot && !active ? 'var(--ke-warn)' : active ? 'var(--ke-line-2)' : 'var(--ke-bar)', !active)}
            {box(268, 164, backup, active ? 'in use' : 'standby', active ? 'var(--ke-bar)' : 'var(--ke-line-2)', active)}
        </svg>
    );
}

export function RoutingLive({ policies }: { policies: any[] }) {
    const [picked, setPicked] = useState('');
    const [, setTick] = useState(0);
    const recorded = useRef<unknown>(null);

    useEffect(() => {
        if (recorded.current === policies) return;
        recorded.current = policies;
        const t = Date.now();
        policies.forEach((p) => {
            const s: RoutingStatus = p.status ?? {};
            const fresh = s.last_evaluated_at && Math.abs(t - Date.parse(s.last_evaluated_at)) < FRESH_MS;
            if (!p.action?.auto) return;
            recordScalingPoint(`route/${p.policy_name}`, { t, value: fresh ? s.last_avg_value ?? null : null, replicas: redirectActive(s) ? 2 : 1 });
        });
        setTick((n) => n + 1);
    }, [policies]);

    const autos = policies.filter((p) => p.action?.auto);
    const p = autos.find((x) => x.policy_name === picked) ?? autos[0];
    if (!p) return null;

    const s: RoutingStatus = p.status ?? {};
    const active = redirectActive(s);
    const points = getScalingPoints(`route/${p.policy_name}`);
    const value = points.length ? points[points.length - 1].value : null;
    const threshold = Number(p.telemetry?.violation_threshold) || 0;
    const hot = value !== null && value >= threshold;
    const primary = p.frontend?.service ?? 'Service';
    const backup = selectorName(p);
    const caller = p.telemetry?.monitor_pod_contains || primary;

    return (
        <div className="ke-grid" style={{ marginBottom: 12 }}>
            <Panel className={hot && !active ? 'ke-rt-panel firing' : 'ke-rt-panel'} span={8} title={`${routingMetricLabel(p.telemetry?.metric)} and route`} hint={p.policy_name}
                actions={autos.length > 1 ? (
                    <select className="ke-select" value={p.policy_name} onChange={(e) => setPicked(e.target.value)} aria-label="Policy">
                        {autos.map((x) => <option key={x.policy_name} value={x.policy_name}>{x.policy_name}</option>)}
                    </select>) : undefined}>
                <div className="ke-rt-head">
                    <div><span>Now</span><b className={hot ? 'hot' : ''}>{value === null ? '—' : fmtUs(value)}</b></div>
                    <div><span>Threshold</span><b>&gt; {fmtUs(threshold)}</b></div>
                    <div><span>Served by</span><b>{active ? backup : primary}</b></div>
                    <Pill status={value === null ? 'idle' : active ? 'good' : hot ? 'warning' : 'good'}>{value === null ? 'No recent data' : active ? 'Rerouted' : hot ? 'Violated' : 'Within limit'}</Pill>
                </div>
                <RuleTimeline points={points} threshold={threshold} above format={fmtUs} name={p.policy_name}
                    stepTitle="Route" stepLabel={(n) => (n > 1 ? 'Backup' : 'Primary')} eventLabel={(_from, to) => (to > 1 ? 'Rerouted' : 'Restored')} />
            </Panel>
            <Panel span={4} title="Traffic path" hint={active ? 'Redirected' : 'Original route'}>
                <RouteFlow caller={caller} primary={primary} backup={backup} active={active} hot={hot} />
                <div className="ke-muted">{active && s.last_target ? `Sent to ${s.last_target}` : `Judged on ${routingMetricLabel(p.telemetry?.metric)} measured at ${caller}`}</div>
            </Panel>
        </div>
    );
}

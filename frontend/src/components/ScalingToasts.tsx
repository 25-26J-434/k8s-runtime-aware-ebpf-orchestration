import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiArrowDownRight, FiArrowUpRight, FiCornerUpLeft, FiShuffle, FiX } from 'react-icons/fi';
import { api } from '../services/api';
import { newScalingActions, type SeenActions } from '../lib/scalingActions';
import { formatScalingValue, scalingMetricLabel } from './ScalingSignals';
import { fmtUs } from '../lib/format';
import { newRoutingChanges, routingMetricLabel, type RoutingChange } from '../lib/routingUnits';
import type { ScalingRule } from '../types/scaling';

const POLL_MS = 3000;
const SHOW_MS = 9000;

type Toast = { id: string; rule: ScalingRule; change?: undefined } | { id: string; change: RoutingChange; rule?: undefined };

/** Announces scaling and routing actions taken by KernelEye, on every page. */
export function ScalingToasts() {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const seen = useRef<SeenActions>(null);
    const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

    useEffect(() => {
        let mounted = true;
        const routes = { current: null as Map<string, string> | null };
        const show = (toast: Toast) => {
            setToasts((cur) => [...cur.slice(-2), toast]);
            timers.current.push(setTimeout(() => setToasts((cur) => cur.filter((t) => t.id !== toast.id)), SHOW_MS));
        };
        const poll = async () => {
            try {
                const policies = await api.getPolicies();
                if (!mounted) return;
                const result = newRoutingChanges(routes.current, Array.isArray(policies) ? policies : []);
                routes.current = result.seen;
                result.fresh.forEach((change) => show({ id: `${change.policy.policy_name}-${change.kind}-${Date.now()}`, change }));
            } catch {
                /* routing is optional too */
            }
            try {
                const rules = await api.getScalingRules();
                if (!mounted) return;
                const result = newScalingActions(seen.current, Array.isArray(rules) ? rules : []);
                seen.current = result.seen;
                result.fresh.forEach((rule) => {
                    show({ id: `${rule._id}-${rule.lastActionAt}`, rule });
                });
            } catch {
                /* scaling is optional: no rules store, no announcements */
            }
        };
        void poll();
        const id = setInterval(poll, POLL_MS);
        return () => {
            mounted = false;
            clearInterval(id);
            timers.current.forEach(clearTimeout);
        };
    }, []);

    return (
        <div className="ke-toasts" role="status" aria-live="polite">
            {toasts.map((toast) => {
                const { id } = toast;
                if (toast.change) {
                    const { policy, kind } = toast.change;
                    const to = String(policy.action?.backend_selector ?? '').split('=').pop();
                    return (
                        <div key={id} className={`ke-toast ${kind === 'rerouted' ? 'up' : 'down'}`}>
                            <span className="ke-toast-icon" aria-hidden>{kind === 'rerouted' ? <FiShuffle /> : <FiCornerUpLeft />}</span>
                            <Link to="/routing" className="ke-toast-body">
                                <span className="ke-toast-title">{kind === 'rerouted' ? 'Rerouted' : 'Route restored'} <b>{policy.frontend?.service}</b></span>
                                <span className="ke-toast-count route">{kind === 'rerouted' ? `→ ${to}` : 'Original route'}</span>
                                {kind === 'rerouted' && policy.status?.last_avg_value !== undefined && (
                                    <span className="ke-toast-why">{routingMetricLabel(policy.telemetry?.metric)} {fmtUs(policy.status.last_avg_value)} &gt; {fmtUs(Number(policy.telemetry?.violation_threshold))}</span>
                                )}
                            </Link>
                            <button type="button" aria-label="Dismiss" onClick={() => setToasts((cur) => cur.filter((t) => t.id !== id))}><FiX /></button>
                        </div>
                    );
                }
                const { rule } = toast;
                const up = (rule.lastTo ?? 0) > (rule.lastFrom ?? 0);
                return (
                    <div key={id} className={`ke-toast ${up ? 'up' : 'down'}`}>
                        <span className="ke-toast-icon" aria-hidden>{up ? <FiArrowUpRight /> : <FiArrowDownRight />}</span>
                        <Link to="/scaling" className="ke-toast-body">
                            <span className="ke-toast-title">{up ? 'Scaled up' : 'Scaled down'} <b>{rule.deployment}</b></span>
                            <span className="ke-toast-count">{rule.lastFrom} → {rule.lastTo} <em>pods</em></span>
                            {rule.lastValue !== undefined && (
                                <span className="ke-toast-why">{scalingMetricLabel(rule.metric)} {formatScalingValue(rule.metric, rule.lastValue)} {rule.operator} {formatScalingValue(rule.metric, rule.threshold)}</span>
                            )}
                        </Link>
                        <button type="button" aria-label="Dismiss" onClick={() => setToasts((cur) => cur.filter((t) => t.id !== id))}><FiX /></button>
                    </div>
                );
            })}
        </div>
    );
}

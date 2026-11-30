import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiArrowDownRight, FiArrowUpRight, FiX } from 'react-icons/fi';
import { api } from '../services/api';
import { newScalingActions, type SeenActions } from '../lib/scalingActions';
import { formatScalingValue, scalingMetricLabel } from './ScalingSignals';
import type { ScalingRule } from '../types/scaling';

const POLL_MS = 3000;
const SHOW_MS = 9000;

interface Toast { id: string; rule: ScalingRule }

/** Announces scaling actions taken by KernelEye, on every page. */
export function ScalingToasts() {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const seen = useRef<SeenActions>(null);
    const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

    useEffect(() => {
        let mounted = true;
        const poll = async () => {
            try {
                const rules = await api.getScalingRules();
                if (!mounted) return;
                const result = newScalingActions(seen.current, Array.isArray(rules) ? rules : []);
                seen.current = result.seen;
                result.fresh.forEach((rule) => {
                    const id = `${rule._id}-${rule.lastActionAt}`;
                    setToasts((cur) => [...cur.slice(-2), { id, rule }]);
                    timers.current.push(setTimeout(() => setToasts((cur) => cur.filter((t) => t.id !== id)), SHOW_MS));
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
            {toasts.map(({ id, rule }) => {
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

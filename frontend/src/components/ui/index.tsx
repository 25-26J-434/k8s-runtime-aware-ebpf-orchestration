import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { STATUS, type StatusName } from './palette';

const reduceMotion = () =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Eases a number towards its new value. */
export function useTween(value: number | null, ms = 600): number | null {
    const [shown, setShown] = useState(value);
    const from = useRef(value);
    useEffect(() => {
        if (value === null || from.current === null || reduceMotion()) {
            from.current = value;
            setShown(value);
            return;
        }
        const start = performance.now();
        const a = from.current;
        let raf = 0;
        const step = (now: number) => {
            const k = Math.min(1, (now - start) / ms);
            const v = a + (value - a) * (1 - Math.pow(1 - k, 3));
            from.current = v;
            setShown(v);
            if (k < 1) raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [value, ms]);
    return shown;
}

export function Panel({
    title, hint, actions, span = 12, children, className = '', flush, id,
}: {
    title?: ReactNode; hint?: ReactNode; actions?: ReactNode; span?: number; children: ReactNode;
    className?: string; flush?: boolean; id?: string;
}) {
    return (
        <section className={`ke-panel ${className}`} id={id} style={{ '--span': span } as CSSProperties}>
            {(title || actions) && (
                <header className="ke-panel-head">
                    <div className="ke-panel-titles">
                        <h3>{title}</h3>
                        {hint && <span className="ke-panel-hint">{hint}</span>}
                    </div>
                    {actions && <div className="ke-panel-actions">{actions}</div>}
                </header>
            )}
            <div className={`ke-panel-body ${flush ? 'flush' : ''}`}>{children}</div>
        </section>
    );
}

/** Collapsible dashboard row. */
export function Row({
    id, title, icon, meta, children, defaultOpen = true,
}: { id: string; title: string; icon?: ReactNode; meta?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
    const [open, setOpen] = useState(() => {
        const saved = localStorage.getItem(`ke-row-${id}`);
        return saved === null ? defaultOpen : saved === '1';
    });
    const toggle = () => {
        localStorage.setItem(`ke-row-${id}`, open ? '0' : '1');
        setOpen(!open);
    };
    return (
        <div className="ke-row" id={id} data-section>
            <button type="button" className="ke-row-head" onClick={toggle} aria-expanded={open}>
                <span className={`ke-chevron ${open ? 'open' : ''}`} aria-hidden>▸</span>
                {icon && <span className="ke-row-icon">{icon}</span>}
                <span className="ke-row-title">{title}</span>
                {meta && <span className="ke-row-meta">{meta}</span>}
                <span className="ke-row-line" aria-hidden />
            </button>
            {open && <div className="ke-grid">{children}</div>}
        </div>
    );
}

export function Pill({ status, children }: { status: StatusName; children: ReactNode }) {
    return <span className={`ke-pill ${status}`}><i aria-hidden />{children}</span>;
}

export function Sparkline({ values, color, height = 38 }: { values: (number | null)[]; color: string; height?: number }) {
    const id = useId().replace(/:/g, '');
    const pts = values.slice(-60);
    const real = pts.filter((v): v is number => v !== null);
    if (real.length < 2) return <div className="ke-spark" style={{ height }} />;
    const max = Math.max(...real);
    const min = Math.min(...real);
    const span = max - min || 1;
    const w = 200;
    const step = w / (pts.length - 1);
    let d = '';
    let firstX: number | null = null;
    let lastX = 0;
    pts.forEach((v, i) => {
        if (v === null) return;
        const x = i * step;
        const y = height - 3 - ((v - min) / span) * (height - 8);
        d += `${d ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
        if (firstX === null) firstX = x;
        lastX = x;
    });
    return (
        <svg className="ke-spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" style={{ height }} aria-hidden>
            <defs>
                <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor={color} stopOpacity="0.35" />
                    <stop offset="1" stopColor={color} stopOpacity="0" />
                </linearGradient>
            </defs>
            <path className="ke-spark-area" d={`${d}L${lastX},${height}L${firstX ?? 0},${height}Z`} fill={`url(#${id})`} />
            <path d={d} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        </svg>
    );
}

export function StatTile({
    label, value, format, sub, values, color = '#3987e5', status, span = 2,
}: {
    label: string; value: number | null | undefined; format: (v: number | null) => string; sub?: ReactNode;
    values?: (number | null)[]; color?: string; status?: StatusName; span?: number;
}) {
    const shown = useTween(value ?? null);
    const accent = status && status !== 'idle' && status !== 'good' ? STATUS[status] : color;
    return (
        <div className={`ke-tile ${status ?? ''}`} style={{ '--span': span, '--accent': accent } as CSSProperties}>
            <div className="ke-tile-top">
                <span className="ke-tile-label">{label}</span>
                {status && (status === 'warning' || status === 'critical') && (
                    <Pill status={status}>{status === 'warning' ? 'Warning' : 'High'}</Pill>
                )}
            </div>
            <div className="ke-tile-value">{format(shown)}</div>
            {sub && <div className="ke-tile-sub">{sub}</div>}
            {values && <Sparkline values={values} color={accent} />}
        </div>
    );
}

/** Radial gauge for a bounded percentage. */
export function Gauge({ value, label, sub, status, max = 100, format }: {
    value: number | null; label: string; sub?: ReactNode; status: StatusName; max?: number; format: (v: number | null) => string;
}) {
    const shown = useTween(value);
    const r = 52;
    const len = Math.PI * r * 1.5; // 270 degrees
    const frac = Math.max(0, Math.min(1, (shown ?? 0) / max));
    return (
        <div className="ke-gauge">
            <svg viewBox="0 0 130 112" role="img" aria-label={`${label}: ${format(value)}`}>
                <g transform="rotate(135 65 62)" fill="none" strokeLinecap="round" strokeWidth="10">
                    <circle cx="65" cy="62" r={r} stroke="var(--ke-track)" strokeDasharray={`${len} 999`} />
                    <circle cx="65" cy="62" r={r} stroke={STATUS[status]} strokeDasharray={`${len * frac} 999`} className="ke-gauge-arc" />
                </g>
                <text x="65" y="68" textAnchor="middle" className="ke-gauge-value">{format(shown)}</text>
                <text x="65" y="106" textAnchor="middle" className="ke-gauge-label">{label}</text>
            </svg>
            {sub && <div className="ke-gauge-sub">{sub}</div>}
        </div>
    );
}

export interface BarItem { key: string; label: string; sub?: string; value: number; color?: string; status?: StatusName; extra?: ReactNode }

/** Horizontal ranked bars. */
export function BarList({ items, format, empty = 'No data yet', color = 'var(--ke-bar)', log }: {
    items: BarItem[]; format: (v: number) => string; empty?: string; color?: string; log?: boolean;
}) {
    if (!items.length) return <div className="ke-empty">{empty}</div>;
    const f = (v: number) => (log ? Math.log10(1 + Math.max(0, v)) : v);
    const max = Math.max(...items.map((i) => f(i.value)), 1e-9);
    return (
        <ul className="ke-bars">
            {items.map((i) => (
                <li key={i.key} title={`${i.sub ? `${i.sub}/` : ''}${i.label}: ${format(i.value)}`}>
                    <div className="ke-bar-top">
                        <span className="ke-bar-label">{i.label}{i.sub && <em>{i.sub}</em>}</span>
                        <span className="ke-bar-value">
                            {i.status && i.status !== 'idle' && <i className="ke-dot" style={{ background: STATUS[i.status] }} aria-hidden />}
                            {format(i.value)}{i.extra}
                        </span>
                    </div>
                    <div className="ke-bar-track">
                        <div className="ke-bar-fill" style={{ width: `${Math.max(1.5, (f(i.value) / max) * 100)}%`, background: i.color ?? color }} />
                    </div>
                </li>
            ))}
        </ul>
    );
}

export function Donut({ parts, center, label }: {
    parts: { label: string; value: number; color: string }[]; center: ReactNode; label: string;
}) {
    const total = parts.reduce((s, p) => s + p.value, 0);
    const r = 46;
    const c = 2 * Math.PI * r;
    let off = 0;
    return (
        <div className="ke-donut">
            <div className="ke-donut-chart">
                <svg viewBox="0 0 120 120" role="img" aria-label={label}>
                    <circle cx="60" cy="60" r={r} fill="none" stroke="var(--ke-track)" strokeWidth="12" />
                    {total > 0 && parts.filter((p) => p.value > 0).map((p) => {
                        const len = (p.value / total) * c;
                        const el = (
                            <circle key={p.label} cx="60" cy="60" r={r} fill="none" stroke={p.color} strokeWidth="12"
                                strokeDasharray={`${Math.max(0, len - 2)} ${c - Math.max(0, len - 2)}`} strokeDashoffset={-off}
                                transform="rotate(-90 60 60)" className="ke-donut-arc"><title>{`${p.label}: ${p.value}`}</title></circle>
                        );
                        off += len;
                        return el;
                    })}
                </svg>
                <div className="ke-donut-center">{center}</div>
            </div>
            <ul className="ke-donut-legend">
                {parts.map((p) => (
                    <li key={p.label}><i style={{ background: p.color }} aria-hidden />{p.label}<b>{p.value}</b></li>
                ))}
            </ul>
        </div>
    );
}

export function KV({ items }: { items: [string, ReactNode][] }) {
    return (
        <dl className="ke-kv">
            {items.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
        </dl>
    );
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { scalingEvents, type ScalingPoint } from '../lib/scalingHistory';

const WINDOW_MS = 5 * 60_000;
/** Longer than this between samples means polling was paused: leave a gap, do not guess. */
const GAP_MS = 20_000;
const M = { left: 62, right: 16, top: 16 };
const SIGNAL_H = 190;
const GAP = 34;
const REPLICA_H = 62;
const AXIS_H = 26;
const HEIGHT = M.top + SIGNAL_H + GAP + REPLICA_H + AXIS_H;

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });

/** Rounds an axis maximum up to 1, 2 or 5 times a power of ten. */
function niceMax(v: number): number {
    const p = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9)));
    return ([1, 2, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

/** Splits points wherever samples are missing. */
export function segments<T extends { t: number }>(points: T[]): T[][] {
    const out: T[][] = [];
    points.forEach((p, i) => {
        if (i === 0 || p.t - points[i - 1].t > GAP_MS) out.push([]);
        out[out.length - 1].push(p);
    });
    return out;
}

/** A rule's signal against its threshold, with replicas below on the same time axis. */
export function RuleTimeline({ points, threshold, above, calm = false, format, name, stepTitle = 'Replicas', stepLabel = String, eventLabel = (from, to) => `${from} → ${to}` }: {
    points: ScalingPoint[]; threshold: number; above: boolean; calm?: boolean; format: (v: number) => string; name: string;
    stepTitle?: string; stepLabel?: (n: number) => string; eventLabel?: (from: number, to: number) => string;
}) {
    const box = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(800);
    const [hoverX, setHoverX] = useState<number | null>(null);

    useLayoutEffect(() => {
        if (box.current?.clientWidth) setWidth(box.current.clientWidth);
    }, []);
    useEffect(() => {
        if (!box.current) return;
        const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, e.contentRect.width)));
        ro.observe(box.current);
        return () => ro.disconnect();
    }, []);

    const end = points.length ? points[points.length - 1].t : 0;
    const shown = points.filter((p) => p.t >= end - WINDOW_MS);
    const valid = shown.filter((p): p is ScalingPoint & { value: number } => p.value !== null);
    const ready = valid.length >= 2;

    const start = shown.length ? shown[0].t : 0;
    const span = Math.max(1, end - start);
    const plotW = width - M.left - M.right;
    const x = (t: number) => M.left + ((t - start) / span) * plotW;

    const yMax = niceMax(Math.max(threshold * 1.4, ...valid.map((p) => p.value)));
    const sBase = M.top + SIGNAL_H;
    const y = (v: number) => sBase - (Math.min(v, yMax) / yMax) * SIGNAL_H;
    const thresholdY = y(threshold);

    const reps = shown.filter((p): p is ScalingPoint & { replicas: number } => p.replicas !== null);
    const rTop = sBase + GAP;
    const rBase = rTop + REPLICA_H;
    const rMax = Math.max(2, ...reps.map((p) => p.replicas));
    const ry = (n: number) => rBase - (n / rMax) * (REPLICA_H - 8);

    const px = (n: number) => n.toFixed(1);
    const draw = (seg: typeof valid) => seg.map((p, i) => `${i ? 'L' : 'M'}${px(x(p.t))},${px(y(p.value))}`).join('');
    const valueSegs = segments(valid);
    const line = valueSegs.map(draw).join('');
    const area = valueSegs.map((s) => `${draw(s)}L${px(x(s[s.length - 1].t))},${sBase}L${px(x(s[0].t))},${sBase}Z`).join('');
    const drawSteps = (seg: typeof reps) => seg.map((p, i) => (i ? `H${px(x(p.t))}V${px(ry(p.replicas))}` : `M${px(x(p.t))},${px(ry(p.replicas))}`)).join('');
    const repSegs = segments(reps);
    const steps = repSegs.map(drawSteps).join('');
    const stepArea = repSegs.map((s) => `${drawSteps(s)}V${rBase}H${px(x(s[0].t))}Z`).join('');

    // Label an event only where it does not run into the previous label
    let labelEnd = -Infinity;
    const events = scalingEvents(shown).map((e) => {
        const labelX = Math.min(x(e.t) + 6, width - M.right - eventLabel(e.from, e.to).length * 7);
        const label = labelX > labelEnd;
        if (label) labelEnd = labelX + eventLabel(e.from, e.to).length * 8;
        return { ...e, labelX, label };
    });

    const hot = calm ? 'var(--ke-bar)' : 'var(--ke-warn)';
    const breached = (v: number) => (above ? v > threshold : v < threshold);
    const last = valid[valid.length - 1];
    const ticks = [0, 0.5, 1].map((f) => f * yMax);
    const timeTicks = [0, 1 / 3, 2 / 3, 1].map((f) => start + f * span);
    const hover = hoverX === null || !shown.length ? null
        : shown.reduce((best, p) => (Math.abs(x(p.t) - hoverX) < Math.abs(x(best.t) - hoverX) ? p : best));

    // The side of the threshold that breaches the rule
    const breachTop = above ? M.top : thresholdY;
    const breachH = above ? thresholdY - M.top : sBase - thresholdY;

    return (
        <div className="ke-rt" ref={box} onMouseMove={(e) => setHoverX(e.clientX - e.currentTarget.getBoundingClientRect().left)} onMouseLeave={() => setHoverX(null)}>
            {!ready ? <div className="ke-empty" style={{ height: HEIGHT }}>Collecting samples…</div> : (
                <svg width={width} height={HEIGHT} role="img" aria-label={`${name}: now ${format(last.value)}, threshold ${format(threshold)}, ${stepTitle} ${reps.length ? stepLabel(reps[reps.length - 1].replicas) : 'unknown'}`}>
                    <defs>
                        <linearGradient id="rt-ok" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--ke-bar)" stopOpacity=".28" /><stop offset="1" stopColor="var(--ke-bar)" stopOpacity="0" /></linearGradient>
                        <linearGradient id="rt-hot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={hot} stopOpacity=".5" /><stop offset="1" stopColor={hot} stopOpacity=".12" /></linearGradient>
                        <clipPath id="rt-in"><rect x={M.left} y={above ? thresholdY : M.top - 4} width={plotW} height={above ? sBase - thresholdY + 2 : thresholdY - M.top + 4} /></clipPath>
                        <clipPath id="rt-out"><rect x={M.left} y={breachTop - (above ? 4 : 0)} width={plotW} height={breachH + 4} /></clipPath>
                    </defs>

                    {ticks.map((v) => (
                        <g key={v}>
                            <line x1={M.left} x2={width - M.right} y1={y(v)} y2={y(v)} className="ke-rt-grid" />
                            <text x={M.left - 10} y={y(v) + 4} textAnchor="end" className="ke-rt-axis">{v === 0 ? '0' : format(v)}</text>
                        </g>
                    ))}

                    <path d={area} fill="url(#rt-ok)" clipPath="url(#rt-in)" />
                    <path d={area} fill="url(#rt-hot)" clipPath="url(#rt-out)" />
                    <path d={line} className="ke-rt-line" stroke="var(--ke-bar)" clipPath="url(#rt-in)" />
                    <path d={line} className="ke-rt-line" stroke={hot} clipPath="url(#rt-out)" />

                    <line x1={M.left} x2={width - M.right} y1={thresholdY} y2={thresholdY} className="ke-rt-threshold" />
                    <text x={width - M.right - 8} y={thresholdY + 17} textAnchor="end" className="ke-rt-tag">Threshold {format(threshold)}</text>

                    <text x={M.left - 10} y={rTop - 8} textAnchor="end" className="ke-rt-axis">{stepTitle}</text>
                    <line x1={M.left} x2={width - M.right} y1={rBase} y2={rBase} className="ke-rt-grid" />
                    <path d={stepArea} fill="var(--ke-bar)" fillOpacity=".16" />
                    <path d={steps} className="ke-rt-line" stroke="var(--ke-bar)" />
                    {reps.length > 0 && <text x={M.left - 10} y={ry(reps[reps.length - 1].replicas) + 4} textAnchor="end" className="ke-rt-tag">{stepLabel(reps[reps.length - 1].replicas)}</text>}

                    {events.map((e) => (
                        <g key={e.t}>
                            <line x1={x(e.t)} x2={x(e.t)} y1={M.top} y2={rBase} className="ke-rt-event" />
                            {e.label && <text x={e.labelX} y={rTop - 8} className="ke-rt-tag">{eventLabel(e.from, e.to)}</text>}
                        </g>
                    ))}

                    <circle cx={x(last.t)} cy={y(last.value)} r="5" fill={breached(last.value) ? hot : 'var(--ke-bar)'} stroke="var(--ke-panel)" strokeWidth="2" />

                    {timeTicks.map((t, i) => (
                        <text key={i} x={x(t)} y={HEIGHT - 6} textAnchor={i === 0 ? 'start' : i === 3 ? 'end' : 'middle'} className="ke-rt-axis">{clock(t)}</text>
                    ))}
                    {hover && <line x1={x(hover.t)} x2={x(hover.t)} y1={M.top} y2={rBase} className="ke-rt-cross" />}
                </svg>
            )}
            {ready && hover && (
                <div className="ke-rt-tip" style={{ left: Math.max(0, Math.min(x(hover.t) + 12, width - 170)) }}>
                    <span>{clock(hover.t)}</span>
                    <b>{hover.value === null ? '—' : format(hover.value)}</b>
                    <span>{hover.replicas === null ? `${stepTitle} unknown` : `${stepTitle}: ${stepLabel(hover.replicas)}`}</span>
                </div>
            )}
        </div>
    );
}

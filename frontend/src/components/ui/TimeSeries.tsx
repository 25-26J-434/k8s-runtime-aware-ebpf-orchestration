import { useMemo, useState } from 'react';
import { Line } from 'react-chartjs-2';
import { Chart as ChartJS, LinearScale, PointElement, LineElement, Filler, Tooltip, type ChartOptions, type Plugin } from 'chart.js';
import { SERIES } from './palette';
import type { Sample, SeriesKey } from '../../lib/telemetry';

ChartJS.register(LinearScale, PointElement, LineElement, Filler, Tooltip);

const crosshair: Plugin<'line'> = {
    id: 'ke-crosshair',
    afterDatasetsDraw(chart) {
        const active = chart.tooltip?.getActiveElements?.();
        if (!active?.length) return;
        const { ctx, chartArea } = chart;
        ctx.save();
        ctx.strokeStyle = '#6b6b6b';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(active[0].element.x, chartArea.top);
        ctx.lineTo(active[0].element.x, chartArea.bottom);
        ctx.stroke();
        ctx.restore();
    },
};

export interface SeriesDef { key: SeriesKey; label: string; color?: string }

export function TimeSeries({
    samples, series, format, height = 210, windowMs, max, min = 0, fill = true,
}: {
    samples: Sample[]; series: SeriesDef[]; format: (v: number | null) => string;
    height?: number; windowMs: number; max?: number; min?: number; fill?: boolean;
}) {
    const [hidden, setHidden] = useState<Set<string>>(new Set());
    const end = samples.length ? samples[samples.length - 1].t : 0;
    const visible = useMemo(() => samples.filter((s) => s.t >= end - windowMs), [samples, end, windowMs]);
    const start = visible.length ? Math.max(end - windowMs, visible[0].t) : 0;

    const stats = useMemo(
        () => series.map((s) => {
            const v = visible.map((x) => x[s.key]).filter((x): x is number => x !== null);
            return {
                last: v.length ? v[v.length - 1] : null,
                avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null,
                max: v.length ? Math.max(...v) : null,
            };
        }),
        [visible, series],
    );

    const data = {
        datasets: series.map((s, i) => {
            const color = s.color ?? SERIES[i % SERIES.length];
            return {
                label: s.label,
                data: visible.map((x) => ({ x: x.t, y: x[s.key] as number })),
                hidden: hidden.has(s.key),
                borderColor: color,
                borderWidth: 1.75,
                pointRadius: 0,
                pointHoverRadius: 4,
                pointHoverBackgroundColor: color,
                tension: 0,
                spanGaps: true,
                fill: fill && series.length === 1 ? ('origin' as const) : false,
                backgroundColor: `${color}1f`,
            };
        }),
    };

    const options: ChartOptions<'line'> = {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 350 },
        interaction: { mode: 'index', intersect: false, axis: 'x' },
        layout: { padding: { right: 8, top: 6 } },
        scales: {
            x: {
                type: 'linear', min: start, max: end,
                grid: { display: false }, border: { color: '#303030' },
                ticks: {
                    color: '#8f8f8f', maxTicksLimit: 6, maxRotation: 0, font: { size: 11, family: "'Geist Variable', sans-serif" },
                    callback: (v) => new Date(Number(v)).toLocaleTimeString([], { hour12: false }),
                },
            },
            y: {
                min, max, suggestedMax: max === undefined ? 1 : undefined,
                grid: { color: '#222222' }, border: { display: false },
                ticks: { color: '#8f8f8f', maxTicksLimit: 5, font: { size: 11, family: "'Geist Variable', sans-serif" }, callback: (v) => format(Number(v)) },
            },
        },
        plugins: {
            legend: { display: false },
            tooltip: {
                backgroundColor: '#1c1c1c', borderColor: '#3a3a3a', borderWidth: 1, padding: 10, usePointStyle: true,
                titleColor: '#a1a1a1', bodyColor: '#ededed', cornerRadius: 6, boxPadding: 4,
                callbacks: {
                    title: (i) => new Date(Number(i[0]?.parsed.x)).toLocaleTimeString([], { hour12: false }),
                    label: (i) => ` ${i.dataset.label}: ${format(i.parsed.y)}`,
                },
            },
        },
    };

    return (
        <div className="ke-ts">
            <div style={{ height }} className="ke-ts-plot">
                {visible.length < 2
                    ? <div className="ke-empty"><span className="ke-scan" />Collecting samples…</div>
                    : <Line data={data as any} options={options} plugins={[crosshair]} />}
            </div>
            <table className="ke-legend">
                <thead><tr><th scope="col">Series</th><th scope="col">Last</th><th scope="col">Avg</th><th scope="col">Max</th></tr></thead>
                <tbody>
                    {series.map((s, i) => (
                        <tr key={s.key} className={hidden.has(s.key) ? 'off' : ''}>
                            <td>
                                <button type="button" onClick={() => setHidden((h) => {
                                    const n = new Set(h);
                                    if (n.has(s.key)) n.delete(s.key); else n.add(s.key);
                                    return n;
                                })} title="Show or hide this series">
                                    <i style={{ background: s.color ?? SERIES[i % SERIES.length] }} aria-hidden />{s.label}
                                </button>
                            </td>
                            <td>{format(stats[i].last)}</td><td>{format(stats[i].avg)}</td><td>{format(stats[i].max)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

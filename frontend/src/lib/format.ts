const nf = (v: number, d: number) => v.toLocaleString('en-US', { maximumFractionDigits: d });
type N = number | null | undefined;
const bad = (v: N): v is null | undefined => v === null || v === undefined || !Number.isFinite(v) || v > 1e18;

export const fmtInt = (v: N) => (bad(v) ? '—' : nf(v, 0));

export function fmtCompact(v: N) {
    if (bad(v)) return '—';
    if (Math.abs(v) >= 1e9) return `${nf(v / 1e9, 2)}B`;
    if (Math.abs(v) >= 1e6) return `${nf(v / 1e6, 2)}M`;
    if (Math.abs(v) >= 1e4) return `${nf(v / 1e3, 1)}K`;
    return nf(v, Math.abs(v) < 10 ? 2 : 0);
}

/** Latency given in microseconds. */
export function fmtUs(us: N) {
    if (bad(us)) return '—';
    if (us >= 1e6) return `${nf(us / 1e6, 2)} s`;
    if (us >= 1e3) return `${nf(us / 1e3, us >= 1e5 ? 0 : 1)} ms`;
    return `${nf(us, us < 10 ? 2 : 0)} μs`;
}
export const fmtNs = (ns: N) => (bad(ns) ? '—' : fmtUs(ns / 1000));

export function fmtBytes(b: N) {
    if (bad(b)) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0;
    let v = b;
    while (v >= 1024 && i < u.length - 1) {
        v /= 1024;
        i++;
    }
    return `${nf(v, v < 10 && i > 0 ? 2 : v < 100 && i > 0 ? 1 : 0)} ${u[i]}`;
}
export const fmtBps = (b: N) => (bad(b) ? '—' : `${fmtBytes(b)}/s`);
export const fmtPct = (v: N, d = 1) => (bad(v) ? '—' : `${v.toFixed(d)}%`);
export const fmtRate = (v: N) => (bad(v) ? '—' : `${nf(v, v < 10 ? 2 : v < 100 ? 1 : 0)}/s`);
export const fmtNum = (v: N, d = 2) => (bad(v) ? '—' : nf(v, d));

/** Console theme, validated on #141414. Order is fixed. */
export const SERIES = ['#4a8ae8', '#d07a2d', '#9b72e0', '#d9527a', '#a88a1c'] as const;

/** Status colours: always shown together with a label. */
export const STATUS = { good: 'var(--ke-good)', warning: 'var(--ke-warn)', critical: 'var(--ke-crit)', idle: 'var(--ke-idle)' } as const;
export type StatusName = keyof typeof STATUS;

/** Higher is worse. */
export function grade(v: number | null | undefined, warn: number, crit: number): StatusName {
    if (v === null || v === undefined) return 'idle';
    if (v >= crit) return 'critical';
    if (v >= warn) return 'warning';
    return 'good';
}

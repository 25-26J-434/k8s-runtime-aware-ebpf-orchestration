import type { MetricType } from '../types/scaling';

// Rules store latency in nanoseconds. People enter and read it in milliseconds.
const NS_PER_MS = 1_000_000;

export const isLatency = (m: MetricType) => m !== 'tcp_retrans';

export function thresholdToInput(m: MetricType, stored: number): string {
    return String(isLatency(m) ? stored / NS_PER_MS : stored);
}

export function thresholdFromInput(m: MetricType, text: string): number {
    const v = text.trim() === '' ? NaN : Number(text);
    return isLatency(m) ? Math.round(v * NS_PER_MS) : v;
}

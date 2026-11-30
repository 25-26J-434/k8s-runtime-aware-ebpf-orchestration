// Session history of scaling signals. The daemon returns only the latest value, so
// the page keeps what it has polled. Kept outside React so it survives navigation.

export interface ScalingPoint { t: number; value: number | null; replicas: number | null }
export interface ScalingEvent { t: number; from: number; to: number }

const MAX_POINTS = 600;
const history = new Map<string, ScalingPoint[]>();

export function recordScalingPoint(key: string, point: ScalingPoint) {
    const points = history.get(key) ?? [];
    history.set(key, [...points.slice(-(MAX_POINTS - 1)), point]);
}

export function getScalingPoints(key: string): ScalingPoint[] {
    return history.get(key) ?? [];
}

/** Replica changes seen while the page was open. */
export function scalingEvents(points: ScalingPoint[]): ScalingEvent[] {
    const events: ScalingEvent[] = [];
    let last: number | null = null;
    points.forEach((p) => {
        if (p.replicas === null) return;
        if (last !== null && p.replicas !== last) events.push({ t: p.t, from: last, to: p.replicas });
        last = p.replicas;
    });
    return events;
}

import type { ScalingRule } from '../types/scaling';

/** Action times already seen, by rule. Null until the first poll. */
export type SeenActions = Map<string, string> | null;

/**
 * Rules whose recorded action changed since the last poll. The first poll is only a
 * baseline, so opening the app does not replay old actions.
 */
export function newScalingActions(seen: SeenActions, rules: ScalingRule[]): { seen: Map<string, string>; fresh: ScalingRule[] } {
    const next = new Map<string, string>();
    const fresh: ScalingRule[] = [];
    rules.forEach((r) => {
        const at = r.lastActionAt ?? '';
        next.set(r._id, at);
        const acted = !!at && !at.startsWith('0001') && r.lastFrom !== undefined && r.lastTo !== undefined && r.lastFrom !== r.lastTo;
        if (seen && acted && seen.get(r._id) !== at) fresh.push(r);
    });
    return { seen: next, fresh };
}

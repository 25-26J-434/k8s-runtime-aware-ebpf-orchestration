import type { ClusterGraph } from './model';

export interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface ZoneBox extends Box {
    nodeId: string;
    /** Pods per row inside the zone, for the sub-grid. */
    cols: number;
}

export interface GraphLayout {
    boxes: Map<string, Box>;
    zones: ZoneBox[];
    width: number;
    height: number;
    hasServices: boolean;
    hasExternals: boolean;
}

export const POD_W = 158;
export const POD_H = 54;
export const SVC_W = 176;
export const SVC_H = 46;
export const EXT_W = 150;
export const EXT_H = 40;
export const ZONE_HEADER = 46;

const POD_GAP_X = 14;
const POD_GAP_Y = 12;
const ZONE_PAD = 18;
const ZONE_GAP_X = 48;
const ZONE_GAP_Y = 56;
const LANE_GAP = 120;
const LANE_ITEM_GAP = 18;
const MIN_ZONE_W = 268;
const MAX_ROW_W = 1500;

const EMPTY: GraphLayout = { boxes: new Map(), zones: [], width: 0, height: 0, hasServices: false, hasExternals: false };

function center(box: Box) {
    return box.x + box.w / 2;
}

/**
 * Spreads lane items along x near their preferred positions without overlapping, then
 * recentres the whole lane so a sweep does not push everything to the right.
 */
function placeLane(ids: string[], preferred: Map<string, number>, itemW: number, fallbackStart: number): Map<string, number> {
    const result = new Map<string, number>();
    if (ids.length === 0) return result;
    const ordered = [...ids].sort((a, b) => {
        const pa = preferred.get(a);
        const pb = preferred.get(b);
        if (pa === undefined && pb === undefined) return a.localeCompare(b);
        if (pa === undefined) return 1;
        if (pb === undefined) return -1;
        return pa - pb || a.localeCompare(b);
    });
    let cursor = fallbackStart;
    let shiftSum = 0;
    let shiftCount = 0;
    for (const id of ordered) {
        const want = preferred.get(id);
        const desired = want === undefined ? cursor : want - itemW / 2;
        const x = Math.max(desired, cursor);
        result.set(id, x);
        cursor = x + itemW + LANE_ITEM_GAP;
        if (want !== undefined) {
            shiftSum += x - desired;
            shiftCount += 1;
        }
    }
    const shift = shiftCount ? shiftSum / shiftCount : 0;
    if (shift > 0) {
        const minX = Math.min(...result.values());
        const back = Math.min(shift, Math.max(0, minX - fallbackStart));
        for (const [id, x] of result) result.set(id, x - back);
    }
    return result;
}

/**
 * Deterministic layout: a services lane on top, one zone per node with pods in a grid
 * (sorted by namespace so related pods sit together), and external endpoints at the bottom.
 */
export function layoutGraph(graph: ClusterGraph): GraphLayout {
    if (graph.nodes.length === 0) return EMPTY;

    const boxes = new Map<string, Box>();
    const zones: ZoneBox[] = [];

    // Zone sizes
    const sized = graph.nodes.map((node) => {
        const n = node.podIds.length;
        const cols = n === 0 ? 1 : Math.min(6, Math.max(1, Math.ceil(Math.sqrt(n * 1.6))));
        const rows = n === 0 ? 1 : Math.ceil(n / cols);
        const w = Math.max(MIN_ZONE_W, ZONE_PAD * 2 + cols * POD_W + (cols - 1) * POD_GAP_X);
        const h = ZONE_HEADER + ZONE_PAD * 2 + rows * POD_H + (rows - 1) * POD_GAP_Y;
        return { node, cols, w, h };
    });

    // Pack zones into rows
    const rowLimit = Math.max(MAX_ROW_W, ...sized.map((z) => z.w));
    const rows: typeof sized[] = [];
    let current: typeof sized = [];
    let currentW = 0;
    for (const z of sized) {
        const nextW = currentW + (current.length ? ZONE_GAP_X : 0) + z.w;
        if (current.length && nextW > rowLimit) {
            rows.push(current);
            current = [];
            currentW = 0;
        }
        current.push(z);
        currentW += (current.length > 1 ? ZONE_GAP_X : 0) + z.w;
    }
    if (current.length) rows.push(current);

    const rowWidths = rows.map((row) => row.reduce((s, z, i) => s + z.w + (i ? ZONE_GAP_X : 0), 0));
    const contentW = Math.max(...rowWidths);

    const hasServices = graph.services.size > 0;
    const hasExternals = graph.externals.size > 0;
    const zonesTop = hasServices ? SVC_H + LANE_GAP : 0;

    let y = zonesTop;
    rows.forEach((row, ri) => {
        let x = (contentW - rowWidths[ri]) / 2;
        const rowH = Math.max(...row.map((z) => z.h));
        for (const z of row) {
            zones.push({ nodeId: z.node.id, x, y, w: z.w, h: z.h, cols: z.cols });
            const innerW = z.cols * POD_W + (z.cols - 1) * POD_GAP_X;
            const startX = x + (z.w - innerW) / 2;
            z.node.podIds.forEach((pid, i) => {
                const c = i % z.cols;
                const r = Math.floor(i / z.cols);
                boxes.set(pid, {
                    x: startX + c * (POD_W + POD_GAP_X),
                    y: y + ZONE_HEADER + ZONE_PAD + r * (POD_H + POD_GAP_Y),
                    w: POD_W,
                    h: POD_H,
                });
            });
            x += z.w + ZONE_GAP_X;
        }
        y += rowH + ZONE_GAP_Y;
    });
    const zonesBottom = y - ZONE_GAP_Y;

    // Services lane: each service wants to sit above the centre of its backends.
    if (hasServices) {
        const preferred = new Map<string, number>();
        for (const svc of graph.services.values()) {
            const xs = svc.backendIds.map((p) => boxes.get(p)).filter((b): b is Box => !!b).map(center);
            if (xs.length === 0) {
                // No backends: lean on whatever it routes to.
                for (const r of graph.routes) {
                    const other = r.from === svc.id ? r.to : r.to === svc.id ? r.from : null;
                    const b = other ? boxes.get(other) : undefined;
                    if (b) xs.push(center(b));
                }
            }
            if (xs.length) preferred.set(svc.id, xs.reduce((a, b) => a + b, 0) / xs.length);
        }
        const xs = placeLane([...graph.services.keys()], preferred, SVC_W, 0);
        for (const [id, x] of xs) boxes.set(id, { x, y: 0, w: SVC_W, h: SVC_H });
    }

    // Externals lane below the zones, under the pods they talk to.
    if (hasExternals) {
        const preferred = new Map<string, number>();
        for (const ext of graph.externals.values()) {
            const xs: number[] = [];
            for (const r of graph.routes) {
                const other = r.from === ext.id ? r.to : r.to === ext.id ? r.from : null;
                const b = other ? boxes.get(other) : undefined;
                if (b) xs.push(center(b));
            }
            if (xs.length) preferred.set(ext.id, xs.reduce((a, b) => a + b, 0) / xs.length);
        }
        const xs = placeLane([...graph.externals.keys()], preferred, EXT_W, 0);
        const laneY = zonesBottom + LANE_GAP;
        for (const [id, x] of xs) boxes.set(id, { x, y: laneY, w: EXT_W, h: EXT_H });
    }

    let maxX = contentW;
    let maxY = zonesBottom;
    let minX = 0;
    for (const b of boxes.values()) {
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
        minX = Math.min(minX, b.x);
    }
    if (minX < 0) {
        for (const b of boxes.values()) b.x -= minX;
        for (const z of zones) z.x -= minX;
        maxX -= minX;
    }

    return { boxes, zones, width: maxX, height: maxY, hasServices, hasExternals };
}

export interface EdgeGeometry {
    d: string;
    mid: { x: number; y: number };
}

/**
 * Routes leave the lower of the two boxes from its top edge and enter the upper one from its
 * bottom edge, so arrows never cross a card. Same-row pairs arc over the row.
 */
export function edgePath(from: Box, to: Box): EdgeGeometry {
    const fx = from.x + from.w / 2;
    const tx = to.x + to.w / 2;
    const dy = to.y - from.y;

    let p0: [number, number];
    let p1: [number, number];
    let p2: [number, number];
    let p3: [number, number];

    if (Math.abs(dy) < 8) {
        // Same row: arc above both cards.
        const lift = Math.min(220, 40 + Math.abs(tx - fx) * 0.22);
        p0 = [fx, from.y];
        p3 = [tx, to.y];
        p1 = [fx, from.y - lift];
        p2 = [tx, to.y - lift];
    } else if (dy > 0) {
        p0 = [fx, from.y + from.h];
        p3 = [tx, to.y];
        const midY = (p0[1] + p3[1]) / 2;
        p1 = [fx, midY];
        p2 = [tx, midY];
    } else {
        p0 = [fx, from.y];
        p3 = [tx, to.y + to.h];
        const midY = (p0[1] + p3[1]) / 2;
        p1 = [fx, midY];
        p2 = [tx, midY];
    }

    const mid = {
        x: (p0[0] + 3 * p1[0] + 3 * p2[0] + p3[0]) / 8,
        y: (p0[1] + 3 * p1[1] + 3 * p2[1] + p3[1]) / 8,
    };
    return { d: `M ${p0[0]} ${p0[1]} C ${p1[0]} ${p1[1]}, ${p2[0]} ${p2[1]}, ${p3[0]} ${p3[1]}`, mid };
}

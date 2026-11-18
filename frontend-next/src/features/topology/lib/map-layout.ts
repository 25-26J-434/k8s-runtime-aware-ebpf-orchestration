import type { NodeGroup, RouteGraph } from "./route-graph";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GroupBox extends Rect {
  group: NodeGroup;
}

export interface MapLayout {
  hub: Rect;
  groups: GroupBox[];
  /** Child rects are relative to their group; lane rects are absolute. */
  children: Map<string, Rect & { parent: string }>;
  lanes: Map<string, Rect>;
  /** Absolute rect of every endpoint, for lane placement. */
  absolute: Map<string, Rect>;
}

export const CARD_W = 330;
export const HEADER_H = 74;
export const ROW_H = 46;
export const ROW_GAP = 8;
export const HOST_LABEL_H = 30;
export const HUB_W = 300;
export const HUB_H = 132;
export const SVC_W = 200;
export const SVC_H = 50;
export const EXT_W = 160;
export const EXT_H = 40;

const PAD = 14;
const GROUP_GAP = 150;
const HUB_GAP = 110;
const LANE_GAP = 120;
const LANE_ITEM_GAP = 22;

/** Host band height: a label row, then one row per hostNetwork pod. */
export function hostBandHeight(g: NodeGroup): number {
  const rows = Math.max(1, g.hostPods.length);
  return HOST_LABEL_H + rows * ROW_H + (rows - 1) * ROW_GAP + 10;
}

/** Spread items along a lane near their preferred centres without overlap. */
function placeLane(ids: string[], want: Map<string, number>, w: number, centre: number): Map<string, number> {
  const ordered = [...ids].sort((a, b) => (want.get(a) ?? centre) - (want.get(b) ?? centre) || a.localeCompare(b));
  const out = new Map<string, number>();
  let cursor = -Infinity;
  for (const id of ordered) {
    const desired = (want.get(id) ?? centre) - w / 2;
    const x = Math.max(desired, cursor);
    out.set(id, x);
    cursor = x + w + LANE_ITEM_GAP;
  }
  // Recentre the lane on what it wanted so a left-to-right sweep does not drift it right.
  if (out.size) {
    const drift = [...out].reduce((s, [id, x]) => s + (x + w / 2 - (want.get(id) ?? centre)), 0) / out.size;
    for (const [id, x] of out) out.set(id, x - drift);
  }
  return out;
}

const centreX = (r: Rect) => r.x + r.w / 2;

export function layoutMap(graph: RouteGraph, visible: Set<string>): MapLayout {
  const groups: GroupBox[] = [];
  const children = new Map<string, Rect & { parent: string }>();
  const absolute = new Map<string, Rect>();
  const lanes = new Map<string, Rect>();
  const innerW = CARD_W - PAD * 2;

  let x = 0;
  for (const g of graph.groups) {
    const pods = g.pods.filter((p) => visible.has(p));
    const band = hostBandHeight(g);
    const podsH = pods.length ? ROW_GAP + pods.length * ROW_H + (pods.length - 1) * ROW_GAP : 0;
    const h = HEADER_H + band + podsH + PAD;
    groups.push({ group: g, x, y: 0, w: CARD_W, h });

    const parent = `node:${g.name}`;
    const host = { x: PAD, y: HEADER_H, w: innerW, h: band, parent };
    children.set(g.hostId, host);
    absolute.set(g.hostId, { x: x + host.x, y: host.y, w: host.w, h: host.h });
    pods.forEach((id, i) => {
      const r = { x: PAD, y: HEADER_H + band + ROW_GAP + i * (ROW_H + ROW_GAP), w: innerW, h: ROW_H, parent };
      children.set(id, r);
      absolute.set(id, { x: x + r.x, y: r.y, w: r.w, h: r.h });
    });
    x += CARD_W + GROUP_GAP;
  }

  const width = Math.max(CARD_W, x - GROUP_GAP);
  const hub = { x: width / 2 - HUB_W / 2, y: -HUB_H - HUB_GAP, w: HUB_W, h: HUB_H };
  const bottom = Math.max(0, ...groups.map((g) => g.h));

  const preferOver = (id: string) => {
    const xs: number[] = [];
    for (const r of graph.routes) {
      const other = r.from === id ? r.to : r.to === id ? r.from : null;
      const rect = other ? absolute.get(other) : undefined;
      if (rect) xs.push(centreX(rect));
    }
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined;
  };

  const lane = (kind: "service" | "external", w: number, h: number, y: number) => {
    const ids = [...graph.endpoints.values()].filter((e) => e.kind === kind && visible.has(e.id)).map((e) => e.id);
    const want = new Map<string, number>();
    for (const id of ids) {
      const p = preferOver(id);
      if (p !== undefined) want.set(id, p);
    }
    for (const [id, lx] of placeLane(ids, want, w, width / 2)) {
      const rect = { x: lx, y, w, h };
      lanes.set(id, rect);
      absolute.set(id, rect);
    }
    return ids.length > 0;
  };
  const servicesY = bottom + LANE_GAP;
  const hasServices = lane("service", SVC_W, SVC_H, servicesY);
  lane("external", EXT_W, EXT_H, hasServices ? servicesY + SVC_H + LANE_GAP * 0.8 : servicesY);

  return { hub, groups, children, lanes, absolute };
}

"use client";

import { memo } from "react";
import { BaseEdge, EdgeLabelRenderer, useInternalNode, type Edge, type EdgeProps, type InternalNode } from "@xyflow/react";
import { monoFamily } from "@/lib/theme/tokens";
import { portLabel, type Route } from "../lib/route-graph";
import type { MapPalette } from "./map-nodes";

export type RouteEdgeData = {
  route: Route;
  palette: MapPalette;
  colour: string;
  dim: boolean;
  focused: boolean;
  animate: boolean;
  showLabel: boolean;
  /** +1 / -1 bends a route away from its reverse twin; 0 for a lone route. */
  bend: number;
  /** Both ends in one node card: draw as a bracket outside the card's right edge, this many lanes out. */
  bracket?: number;
  /** y offset from the top of a host band where its routes attach (its header line). */
  hostAnchor?: { source?: number; target?: number };
  /** Both ends sit in different node cards: attach on the facing sides, never top/bottom. */
  sideways?: boolean;
  /** Every route this line stands for (both directions of a pair are drawn as one line). */
  routeIds: string[];
};

type Box = { x: number; y: number; w: number; h: number };

function box(n: InternalNode): Box {
  return { x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y, w: n.measured.width ?? 0, h: n.measured.height ?? 0 };
}

/** Anchor on the side of `a` facing `b`, with the outward normal. */
function anchor(a: Box, b: Box, sideways = false): { x: number; y: number; nx: number; ny: number } {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const dx = b.x + b.w / 2 - ax;
  const dy = b.y + b.h / 2 - ay;
  // Prefer vertical exits for the lanes above and below the cards; card-to-card goes sideways.
  if (!sideways && (Math.abs(dy) * 1.6 > Math.abs(dx) || Math.abs(dy) > a.h)) {
    const down = dy > 0;
    const spread = Math.max(-a.w / 2 + 12, Math.min(a.w / 2 - 12, dx * 0.15));
    return { x: ax + spread, y: down ? a.y + a.h : a.y, nx: 0, ny: down ? 1 : -1 };
  }
  const right = dx > 0;
  return { x: right ? a.x + a.w : a.x, y: ay, nx: right ? 1 : -1, ny: 0 };
}

/** Same-card route: leave and enter on the right, bulging out past the card edge. */
function bracket(s: Box, t: Box, level: number, sy?: number, ty?: number) {
  const ay = s.y + (sy ?? s.h / 2);
  const by = t.y + (ty ?? t.h / 2);
  const ax = s.x + s.w;
  const bx = t.x + t.w;
  const out = Math.max(ax, bx) + 26 + level * 14;
  const path = `M ${ax},${ay} C ${out},${ay} ${out},${by} ${bx},${by}`;
  return { path, mid: { x: (ax + 3 * out + 3 * out + bx) / 8, y: (ay + by) / 2 }, length: Math.abs(by - ay) + 2 * (out - ax) };
}

function geometry(s: Box, t: Box, bend: number, sy?: number, ty?: number, sideways = false) {
  // Host bands are tall; attach at their header line so routes do not cut through the pod rows.
  const sa = sy !== undefined ? { ...s, y: s.y + sy - 1, h: 2 } : s;
  const ta = ty !== undefined ? { ...t, y: t.y + ty - 1, h: 2 } : t;
  const a = anchor(sa, ta, sideways);
  const b = anchor(ta, sa, sideways);
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const pull = Math.min(160, Math.max(36, dist * 0.38));
  // Offset twin routes sideways so both directions stay visible.
  const ox = bend * 7 * (a.ny !== 0 ? 1 : 0);
  const oy = bend * 7 * (a.nx !== 0 ? 1 : 0);
  const p0 = { x: a.x + ox, y: a.y + oy };
  const p3 = { x: b.x + ox, y: b.y + oy };
  const c1 = { x: p0.x + a.nx * pull + bend * 18, y: p0.y + a.ny * pull };
  const c2 = { x: p3.x + b.nx * pull + bend * 18, y: p3.y + b.ny * pull };
  const path = `M ${p0.x},${p0.y} C ${c1.x},${c1.y} ${c2.x},${c2.y} ${p3.x},${p3.y}`;
  const mid = { x: (p0.x + 3 * c1.x + 3 * c2.x + p3.x) / 8, y: (p0.y + 3 * c1.y + 3 * c2.y + p3.y) / 8 };
  return { path, mid, length: dist };
}

function label(route: Route): string {
  if (route.kind === "selector") return "selects";
  if (route.kind === "redirect") return `redirect :${route.ports[0]} → :${route.ports[1]}`;
  const first = route.ports[0];
  const name = first !== undefined ? portLabel(first) : "tcp";
  const more = route.ports.length > 1 ? ` +${route.ports.length - 1}` : "";
  return `${name}${more}`;
}

export const RouteEdge = memo(function RouteEdge({ id, source, target, markerEnd, markerStart, data }: EdgeProps<Edge<RouteEdgeData>>) {
  const s = useInternalNode(source);
  const t = useInternalNode(target);
  if (!s || !t || !data) return null;
  const { route, palette: p, colour, dim, focused, animate, showLabel, bend, hostAnchor } = data;
  const { path, mid, length } =
    data.bracket !== undefined
      ? bracket(box(s), box(t), data.bracket, hostAnchor?.source, hostAnchor?.target)
      : geometry(box(s), box(t), bend, hostAnchor?.source, hostAnchor?.target, data.sideways);

  const live = route.kind === "traffic" && route.live > 0;
  const baseWidth = route.kind === "selector" ? 1.2 : route.kind === "redirect" ? 2 : live ? 1.6 + Math.min(3.2, Math.log2(1 + route.live)) : 1.3;
  const width = focused ? baseWidth + 1.2 : baseWidth;
  const opacity = route.kind === "selector" ? (focused ? 0.85 : 0.45) : live || focused ? 0.95 : 0.55;
  const dash = route.kind === "selector" ? "5 5" : route.kind === "redirect" ? "2 5" : live ? undefined : "4 4";

  // More live flows → more particles and a slightly faster pace; speed is in px/s so long routes are not hurried.
  const particles = live ? Math.min(3, 1 + Math.floor(Math.log2(route.live + 1))) : route.kind === "redirect" ? 1 : 0;
  const duration = Math.max(1.4, length / (70 + Math.min(80, route.live * 6)));

  return (
    <>
      {focused && !dim && <path d={path} fill="none" stroke={colour} strokeOpacity={0.18} strokeWidth={width + 7} strokeLinecap="round" />}
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        markerStart={markerStart}
        interactionWidth={18}
        style={{ stroke: colour, strokeWidth: width, strokeOpacity: opacity, strokeDasharray: dash, transition: "stroke-opacity 160ms ease" }}
      />
      {animate && !dim && particles > 0 &&
        Array.from({ length: particles }, (_, i) => (
          <circle key={i} r={focused ? 3.4 : 2.6} fill={colour} stroke={p.raised} strokeWidth={1}>
            <animateMotion dur={`${duration}s`} repeatCount="indefinite" path={path} begin={`${(-i * duration) / particles}s`} rotate="auto" />
          </circle>
        ))}
      {(showLabel || focused) && !dim && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan"
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${mid.x}px, ${mid.y}px)`,
              pointerEvents: "none",
              padding: "2px 7px",
              borderRadius: 999,
              fontSize: 10.5,
              fontWeight: 600,
              fontFamily: monoFamily,
              whiteSpace: "nowrap",
              color: colour,
              background: p.raised,
              border: `1px solid ${colour}55`,
              boxShadow: p.dark ? "0 1px 4px rgba(0,0,0,0.4)" : "0 1px 3px rgba(15,23,42,0.1)",
              zIndex: focused ? 2 : 1,
            }}
          >
            {label(route)}
            {route.kind === "traffic" && (
              <span style={{ color: p.muted, fontWeight: 500 }}>
                {" · "}
                {route.live > 0 ? `${route.live} live` : `${route.flows} closed`}
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

export type TrunkEdgeData = { colour: string; animate: boolean };

/** Hub → node connector: an elbow with rounded corners, a soft glow and a pulse running down it. */
export const TrunkEdge = memo(function TrunkEdge({ id, source, target, data }: EdgeProps<Edge<TrunkEdgeData>>) {
  const s = useInternalNode(source);
  const t = useInternalNode(target);
  if (!s || !t || !data) return null;
  const a = box(s);
  const b = box(t);
  const x0 = a.x + a.w / 2;
  const y0 = a.y + a.h;
  const x1 = b.x + b.w / 2;
  const y1 = b.y;
  const midY = (y0 + y1) / 2;
  const r = Math.min(18, Math.abs(x1 - x0) / 2, (y1 - y0) / 4);
  const dir = Math.sign(x1 - x0);
  const path =
    dir === 0 || r < 1
      ? `M ${x0},${y0} L ${x1},${y1}`
      : `M ${x0},${y0} L ${x0},${midY - r} Q ${x0},${midY} ${x0 + dir * r},${midY} L ${x1 - dir * r},${midY} Q ${x1},${midY} ${x1},${midY + r} L ${x1},${y1}`;
  const c = data.colour;
  return (
    <g>
      <path d={path} fill="none" stroke={c} strokeOpacity={0.18} strokeWidth={8} strokeLinecap="round" />
      <BaseEdge id={id} path={path} style={{ stroke: c, strokeWidth: 2, strokeOpacity: 0.9 }} />
      <circle cx={(x0 + x1) / 2} cy={midY} r={4} fill={c} />
      <circle cx={x1} cy={y1} r={5} fill={c} stroke="#fff" strokeWidth={1.5} />
      {data.animate && (
        <circle r={3} fill="#fff" stroke={c} strokeWidth={1.5}>
          <animateMotion dur="2.6s" repeatCount="indefinite" path={path} />
        </circle>
      )}
    </g>
  );
});

export const edgeTypes = { route: RouteEdge, trunk: TrunkEdge };

"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeChange,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Button, Tooltip, theme } from "antd";
import { DragOutlined, UndoOutlined } from "@ant-design/icons";
import { useColorMode } from "@/app/providers";
import { layoutMap } from "../lib/map-layout";
import { neighbourhood, type Route, type RouteGraph } from "../lib/route-graph";
import type { Severity } from "../lib/recommendations";
import { nodeTypes, type MapPalette, type PodChips } from "./map-nodes";
import { edgeTypes, type RouteEdgeData, type TrunkEdgeData } from "./RouteEdge";
import { hoverEnter, hoverLeave, useTopologyHover } from "../hooks/hover-store";

/** Muted categorical colours for namespaces; readable on light and dark surfaces. */
const NS_COLOURS = ["#4f7cac", "#c98b3a", "#5f9e7a", "#9a7bb5", "#c1675f", "#3c9aa5", "#b07aa1", "#8a8f3a"];

/** One accent per node card, brighter on dark so the glow reads. */
const ACCENTS_DARK = ["#a78bfa", "#60a5fa", "#2dd4bf", "#fbbf24", "#f472b6", "#a3e635"];
const ACCENTS_LIGHT = ["#7c3aed", "#2563eb", "#0d9488", "#d97706", "#db2777", "#65a30d"];

export interface RouteMapProps {
  graph: RouteGraph;
  /** Endpoint ids to draw. */
  visible: Set<string>;
  routes: Route[];
  selected: string | null;
  findings: Record<string, Severity>;
  animate: boolean;
  showLabels: boolean;
  /** Search hits; everything else is dimmed while non-empty. */
  matches: Set<string>;
  /** DNS latency and retransmissions per "namespace/pod", for the row chips. */
  podChips: Record<string, PodChips>;
  hubTitle: string;
  hubSubtitle: string;
  /** Changes only when the user changes what is shown; the view re-fits then, not on live updates. */
  fitKey: string;
  onSelect: (key: string | null) => void;
}

export const nsColourFor = (namespaces: string[]) => (ns: string) => NS_COLOURS[Math.max(0, namespaces.indexOf(ns)) % NS_COLOURS.length] ?? "#4f7cac";

function FitOnChange({ fitKey }: { fitKey: string }) {
  const { fitView } = useReactFlow();
  const first = useRef(true);
  useEffect(() => {
    const t = window.setTimeout(() => fitView({ padding: 0.08, duration: first.current ? 0 : 400, maxZoom: 1.15 }), 80);
    first.current = false;
    return () => window.clearTimeout(t);
  }, [fitKey, fitView]);
  return null;
}

const REDUCED = "(prefers-reduced-motion: reduce)";
function usePrefersReducedMotion() {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(REDUCED);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );
}

const LAYOUT_KEY = "topology-layout-v1";

/** Where the user dragged things to, kept per browser. Missing entries use the automatic layout. */
function useDraggedPositions() {
  const [moved, setMoved] = useState<Record<string, XYPosition>>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? "{}") as Record<string, XYPosition>;
    } catch {
      return {};
    }
  });
  const save = useCallback((next: Record<string, XYPosition>) => {
    try {
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
      /* storage blocked: positions still hold for this session */
    }
  }, []);
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setMoved((prev) => {
      let next = prev;
      for (const c of changes) {
        if (c.type !== "position" || !c.position) continue;
        if (next === prev) next = { ...prev };
        next[c.id] = c.position;
      }
      return next;
    });
  }, []);
  const reset = useCallback(() => {
    setMoved({});
    save({});
  }, [save]);
  return { moved, onNodesChange, persist: () => save(moved), reset };
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(1200);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

function RouteMapImpl({ graph, visible, routes, selected, findings, animate, showLabels, matches, podChips, hubTitle, hubSubtitle, fitKey, onSelect }: RouteMapProps) {
  const hover = useTopologyHover((s) => s.hover);
  const { token } = theme.useToken();
  const { mode } = useColorMode();
  const dark = mode === "dark";
  const reducedMotion = usePrefersReducedMotion();
  const moving = animate && !reducedMotion;
  const { ref, width } = useWidth<HTMLDivElement>();
  const drag = useDraggedPositions();
  const compact = width < 720;

  const palette = useMemo<MapPalette>(
    () => ({
      text: token.colorText,
      muted: token.colorTextDescription,
      faint: token.colorTextQuaternary,
      surface: dark ? "rgba(255,255,255,0.03)" : "#f6f7f9",
      raised: token.colorBgContainer,
      border: token.colorBorder,
      primary: token.colorPrimary,
      ok: token.colorSuccess,
      warn: token.colorWarning,
      crit: token.colorError,
      live: dark ? "#38bdf8" : "#0284c7",
      selector: dark ? "#a78bfa" : "#7c3aed",
      redirect: "#f97316",
      dark,
    }),
    [token, dark],
  );

  const nsColour = useMemo(() => nsColourFor(graph.namespaces), [graph.namespaces]);
  const layout = useMemo(() => layoutMap(graph, visible), [graph, visible]);

  const accentOf = useMemo(() => {
    const accents = dark ? ACCENTS_DARK : ACCENTS_LIGHT;
    const m = new Map<string, string>();
    graph.groups.forEach((g, i) => m.set(g.name, accents[i % accents.length] ?? palette.primary));
    return m;
  }, [graph.groups, dark, palette.primary]);

  const liveCount = useMemo(() => {
    const out = new Map<string, number>();
    for (const r of routes) {
      if (r.kind !== "traffic" || !r.live) continue;
      out.set(r.from, (out.get(r.from) ?? 0) + r.live);
      out.set(r.to, (out.get(r.to) ?? 0) + r.live);
    }
    return out;
  }, [routes]);

  // Node data depends only on the cluster picture. Hover and search never touch it, so the
  // memoised card components skip re-rendering; highlighting is done with CSS classes below.
  const baseNodes = useMemo<Node[]>(() => {
    const out: Node[] = [];
    out.push({
      id: "hub", type: "hub", position: { x: layout.hub.x, y: layout.hub.y }, width: layout.hub.w, height: layout.hub.h,
      zIndex: 2, draggable: true, selectable: false, data: { title: hubTitle, subtitle: hubSubtitle, palette },
    });
    for (const box of layout.groups) {
      const g = box.group;
      const live = [g.hostId, ...g.pods].reduce((s, m) => s + (liveCount.get(m) ?? 0), 0);
      out.push({
        id: `node:${g.name}`, type: "cluster", position: { x: box.x, y: box.y }, width: box.w, height: box.h, zIndex: 0, draggable: true,
        data: { name: g.name, role: g.role, ip: g.ip, status: g.status, pods: g.pods.length + g.hostPods.length, accent: accentOf.get(g.name), live, palette },
      });
    }
    for (const [id, r] of layout.children) {
      const e = graph.endpoints.get(id);
      if (!e) continue;
      const base = { id, parentId: r.parent, extent: "parent" as const, position: { x: r.x, y: r.y }, width: r.w, height: r.h, zIndex: 2, draggable: false };
      if (e.kind === "host") {
        const g = graph.groups.find((x) => x.hostId === id);
        if (!g) continue;
        out.push({
          ...base, type: "host",
          data: { ip: g.ip, pods: g.hostPods, accent: accentOf.get(g.name), nsColour, chips: g.hostPods.map((p) => podChips[`${p.namespace}/${p.name}`]), live: liveCount.get(id) ?? 0, palette },
        });
      } else {
        out.push({
          ...base, type: "pod",
          data: {
            name: e.label, namespace: e.namespace ?? "", status: e.status ?? "", ip: e.ip, nsColour: nsColour(e.namespace ?? ""), accent: accentOf.get(e.node ?? ""),
            finding: findings[`${e.namespace}/${e.label}`], live: liveCount.get(id) ?? 0, chips: podChips[`${e.namespace}/${e.label}`], palette,
          },
        });
      }
    }
    for (const [id, r] of layout.lanes) {
      const e = graph.endpoints.get(id);
      if (!e) continue;
      const base = { id, position: { x: r.x, y: r.y }, width: r.w, height: r.h, zIndex: 2, draggable: true };
      if (e.kind === "service") {
        out.push({ ...base, type: "service", data: { name: e.label, namespace: e.namespace ?? "", ip: e.ip, backends: e.members?.length ?? 0, nsColour: nsColour(e.namespace ?? ""), palette } });
      } else {
        out.push({ ...base, type: "external", data: { ip: e.ip ?? e.label, palette } });
      }
    }
    return out;
  }, [layout, graph, palette, nsColour, findings, liveCount, accentOf, podChips, hubTitle, hubSubtitle]);

  const baseEdges = useMemo(() => {
    const drawn = new Set(layout.absolute.keys());
    const parentOf = (id: string) => layout.children.get(id)?.parent;
    const isHost = (id: string) => graph.endpoints.get(id)?.kind === "host";
    const bracketLevel = new Map<string, number>();
    const trunks: Edge<TrunkEdgeData>[] = layout.groups.map((b) => ({
      id: `trunk:node:${b.group.name}`, source: "hub", target: `node:${b.group.name}`, type: "trunk", zIndex: 0, selectable: false, focusable: false,
      data: { colour: accentOf.get(b.group.name) ?? palette.primary, animate: moving },
    }));
    // Traffic both ways between the same two endpoints is drawn as one line with two arrowheads.
    const lines: Route[][] = [];
    const pairIndex = new Map<string, number>();
    for (const r of routes) {
      if (!drawn.has(r.from) || !drawn.has(r.to)) continue;
      if (r.kind !== "traffic") {
        lines.push([r]);
        continue;
      }
      const key = r.from < r.to ? `${r.from}|${r.to}` : `${r.to}|${r.from}`;
      const at = pairIndex.get(key);
      if (at === undefined) {
        pairIndex.set(key, lines.length);
        lines.push([r]);
      } else lines[at]!.push(r);
    }
    const routeEdges: Edge<RouteEdgeData>[] = lines
      .map((group) => {
        const lead = group.reduce((a, b) => (b.live > a.live || (b.live === a.live && b.flows > a.flows) ? b : a));
        const r: Route =
          group.length === 1
            ? lead
            : {
                ...lead,
                ports: [...new Set(group.flatMap((g) => g.ports))],
                flows: group.reduce((s, g) => s + g.flows, 0),
                live: group.reduce((s, g) => s + g.live, 0),
                bidirectional: true,
              };
        const both = group.length > 1;
        const colour = r.kind === "selector" ? palette.selector : r.kind === "redirect" ? palette.redirect : r.live > 0 ? palette.live : palette.muted;
        const pa = parentOf(r.from);
        const pb = parentOf(r.to);
        const sameCard = pa !== undefined && pa === pb;
        let bracket: number | undefined;
        if (sameCard) {
          bracket = bracketLevel.get(pa) ?? 0;
          bracketLevel.set(pa, bracket + 1);
        }
        return {
          id: r.id, source: r.from, target: r.to, type: "route", zIndex: 1,
          markerEnd: r.kind === "selector" ? undefined : { type: MarkerType.ArrowClosed, color: colour, width: 16, height: 16 },
          markerStart: both ? { type: MarkerType.ArrowClosed, color: colour, width: 16, height: 16 } : undefined,
          data: {
            route: r, routeIds: group.map((g) => g.id), palette, colour, dim: false, focused: false, animate: moving,
            showLabel: showLabels && r.kind !== "selector",
            bend: 0,
            bracket,
            sideways: pa !== undefined && pb !== undefined && !sameCard,
            hostAnchor: { source: isHost(r.from) ? 15 : undefined, target: isHost(r.to) ? 15 : undefined },
          },
        };
      });
    return { trunks, routeEdges };
  }, [routes, layout, graph, palette, moving, showLabels, accentOf]);

  const focusKey = hover ?? selected;
  const focus = useMemo(() => neighbourhood({ ...graph, routes }, focusKey), [graph, routes, focusKey]);

  // Only class names change on hover; unchanged nodes keep their object identity.
  const nodes = useMemo(() => {
    const active = focus.ids.size > 0;
    const searching = !active && matches.size > 0;
    return baseNodes.map((n) => {
      let cls = "";
      if (n.id === "hub") cls = active ? "rm-dim" : "";
      else if (n.type === "cluster") {
        const g = graph.groups.find((x) => `node:${x.name}` === n.id);
        const touched = !!g && (focusKey === n.id || focus.ids.has(g.hostId) || g.pods.some((p) => focus.ids.has(p)));
        cls = focusKey === n.id ? "rm-focus" : active && !touched ? "rm-dim" : "";
      } else if (active) cls = n.id === focusKey ? "rm-focus" : focus.ids.has(n.id) ? "" : "rm-dim";
      else if (searching) cls = matches.has(n.id) ? "rm-match" : "rm-dim";
      const pos = drag.moved[n.id];
      if ((n.className ?? "") === cls && !pos) return n;
      return { ...n, className: cls, ...(pos ? { position: pos } : {}) };
    });
  }, [baseNodes, focus, focusKey, matches, graph.groups, drag.moved]);

  const edges = useMemo<Edge[]>(() => {
    const active = focus.ids.size > 0;
    const trunks = baseEdges.trunks.map((e) => {
      const g = graph.groups.find((x) => e.target === `node:${x.name}`);
      const touched = !!g && (focusKey === e.target || focus.ids.has(g.hostId) || g.pods.some((p) => focus.ids.has(p)));
      return active && !touched ? { ...e, className: "rm-dim" } : e;
    });
    const routesOut = baseEdges.routeEdges.map((e) => {
      const r = e.data!.route;
      const focused = e.data!.routeIds.some((id) => focus.routeIds.has(id));
      const dim = active ? !focused : matches.size ? !(matches.has(r.from) || matches.has(r.to)) : false;
      if (!focused && !dim) return e;
      // Labels live in a separate layer the class cannot reach, so only they need `dim` in data.
      const data = focused || (dim && e.data!.showLabel) ? { ...e.data!, focused, dim } : e.data!;
      return { ...e, className: dim ? "rm-dim" : undefined, zIndex: focused ? 3 : 1, data };
    });
    return [...trunks, ...routesOut];
  }, [baseEdges, focus, focusKey, matches, graph.groups]);

  return (
    <div ref={ref} style={{ width: "100%", height: "100%" }}>
      <style>{`
        .rm-flow .react-flow__handle{opacity:0;pointer-events:none;min-width:0;min-height:0;width:1px;height:1px;border:0}
        .rm-flow .react-flow__node{cursor:pointer;transition:opacity 160ms ease}
        .rm-flow .react-flow__node.draggable{cursor:grab}
        .rm-flow .react-flow__node.dragging{cursor:grabbing;transition:none}
        .rm-flow .react-flow__node-cluster.dragging>div{box-shadow:0 18px 40px rgba(0,0,0,.35)!important}
        .rm-flow .react-flow__node.rm-dim{opacity:.16}
        .rm-flow .react-flow__node.rm-focus>div,.rm-flow .react-flow__node.rm-match>div{outline:2px solid var(--rm-focus);outline-offset:3px;border-radius:12px}
        .rm-flow .react-flow__node-cluster.rm-focus>div{outline-offset:4px;border-radius:16px}
        .rm-flow .react-flow__node.rm-match>div{outline-color:var(--rm-match)}
        .rm-flow .react-flow__edge-interaction{cursor:pointer}
        .rm-flow .react-flow__edge{transition:opacity 160ms ease}
        .rm-flow .react-flow__edge.rm-dim{opacity:.08}
        @keyframes rm-pulse{0%,100%{opacity:1}50%{opacity:.3}}
        .rm-pulse{animation:rm-pulse 1.6s ease-in-out infinite}
        @media (prefers-reduced-motion: reduce){.rm-pulse{animation:none}}
      `}</style>
      <ReactFlow
        className="rm-flow"
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable
        nodeDragThreshold={4}
        onNodesChange={drag.onNodesChange}
        onNodeDragStop={drag.persist}
        nodesConnectable={false}
        elementsSelectable={false}
        minZoom={0.1}
        maxZoom={2.5}
        colorMode={mode}
        onNodeMouseEnter={(_, n) => n.id !== "hub" && hoverEnter(n.id)}
        onNodeMouseLeave={hoverLeave}
        onEdgeMouseEnter={(_, e) => e.type === "route" && hoverEnter(`route:${e.id}`)}
        onEdgeMouseLeave={hoverLeave}
        onNodeClick={(_, n) => n.id !== "hub" && onSelect(selected === n.id ? null : n.id)}
        onEdgeClick={(_, e) => e.type === "route" && onSelect(selected === `route:${e.id}` ? null : `route:${e.id}`)}
        onPaneClick={() => onSelect(null)}
        proOptions={{ hideAttribution: true }}
        style={
          {
            "--rm-focus": palette.primary,
            "--rm-match": token.colorWarning,
            background: dark
              ? "radial-gradient(ellipse at 50% 0%, rgba(59,130,246,0.12), transparent 60%), #0e1117"
              : "radial-gradient(ellipse at 50% 0%, rgba(37,99,235,0.07), transparent 60%), #f8fafc",
          } as React.CSSProperties
        }
      >
        <FitOnChange fitKey={`${fitKey}|${compact}`} />
        <Panel position="top-left">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Tooltip title="Put every card back where the automatic layout places it">
              <Button size="small" icon={<UndoOutlined />} onClick={drag.reset} disabled={Object.keys(drag.moved).length === 0}>
                Reset layout
              </Button>
            </Tooltip>
            {!compact && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: palette.muted }}>
                <DragOutlined /> Drag cards and services to rearrange
              </span>
            )}
          </div>
        </Panel>
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color={dark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.12)"} />
        <Controls showInteractive={false} position="bottom-right" />
        {!compact && (
          <MiniMap
            pannable
            zoomable
            position="top-right"
            style={{ width: 160, height: 100, border: `1px solid ${token.colorBorderSecondary}`, borderRadius: 8 }}
            maskColor={dark ? "rgba(0,0,0,0.55)" : "rgba(240,242,246,0.7)"}
            nodeColor={(n) => (n.type === "cluster" ? accentOf.get(n.id.slice(5)) ?? palette.border : n.type === "hub" ? palette.primary : n.type === "service" ? palette.selector : n.type === "external" ? palette.muted : "transparent")}
            nodeStrokeWidth={0}
          />
        )}
        <Panel position={compact ? "top-left" : "bottom-center"}>
          <Legend palette={palette} compact={compact} />
        </Panel>
      </ReactFlow>
    </div>
  );
}

/** Memoised so typing in the toolbar or the side panel does not re-render the map. */
export const RouteMap = memo(RouteMapImpl);

function Legend({ palette: p, compact }: { palette: MapPalette; compact: boolean }) {
  const line = (colour: string, dash?: string) => (
    <svg width="22" height="8" aria-hidden>
      <line x1="1" y1="4" x2="21" y2="4" stroke={colour} strokeWidth="2" strokeDasharray={dash} strokeLinecap="round" />
    </svg>
  );
  const item = (icon: React.ReactNode, text: string) => (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
      {icon}
      {text}
    </span>
  );
  const dot = (c: string) => <span style={{ width: 8, height: 8, borderRadius: "50%", background: c }} />;
  const divider = compact ? null : <span style={{ width: 1, height: 14, background: p.border }} />;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "center",
        gap: compact ? "4px 10px" : "6px 14px",
        maxWidth: compact ? 260 : 820,
        padding: compact ? "6px 10px" : "8px 16px",
        borderRadius: compact ? 10 : 999,
        fontSize: compact ? 10.5 : 11.5,
        color: p.muted,
        background: p.dark ? "rgba(22,26,34,0.94)" : "rgba(255,255,255,0.96)",
        border: `1px solid ${p.border}`,
        boxShadow: p.dark ? "0 2px 8px rgba(0,0,0,0.4)" : "0 2px 8px rgba(15,23,42,0.08)",
      }}
    >
      {item(dot(p.ok), "Healthy")}
      {item(dot(p.warn), "Pending")}
      {item(dot(p.crit), "Failing")}
      {divider}
      {item(line(p.live), "Live TCP")}
      {item(line(p.muted, "4 4"), "Closed")}
      {item(line(p.selector, "5 5"), "Service → pod")}
      {item(line(p.redirect, "2 5"), "eBPF redirect")}
      {divider}
      {item(<span style={{ width: 14, height: 10, border: `1px dashed ${p.muted}`, borderRadius: 3 }} />, "Host network")}
    </div>
  );
}

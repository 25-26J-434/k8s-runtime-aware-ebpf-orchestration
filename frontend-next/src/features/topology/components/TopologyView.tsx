"use client";

import { useCallback, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button, Checkbox, Descriptions, Empty, Flex, Input, Select, Skeleton, Space, Switch, Tooltip, Typography, theme } from "antd";
import {
  ArrowRightOutlined,
  DeleteOutlined,
  FileTextOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SwapOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { PageHeader } from "@/components/common/PageHeader";
import { ErrorState } from "@/components/common/feedback";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { StatusText } from "@/components/common/StatusText";
import type { Tone } from "@/components/common/tone";
import { useMetricsStore } from "@/features/dashboard/hooks/metrics-store";
import { useRestartPod } from "@/features/health/hooks/use-health-actions";
import { monoFamily } from "@/lib/theme/tokens";
import type { ClusterNode } from "@/types/cluster";
import { fetchPodLogs, useDeletePod, useTopology } from "../hooks/use-topology";
import { useRouteSources } from "../hooks/use-routes";
import { useRecommendations, useRecommendationThresholds } from "../hooks/use-recommendations";
import type { Recommendation, Severity } from "../lib/recommendations";
import { buildRouteGraph, portLabel, type Endpoint, type Route, type RouteGraph } from "../lib/route-graph";
import { RecommendationsDrawer } from "./RecommendationsDrawer";
import { hoverEnter, hoverLeave } from "../hooks/hover-store";
import { StatCards } from "./StatCards";
import type { PodChips } from "./map-nodes";

const RouteMap = dynamic(() => import("./RouteMap").then((m) => m.RouteMap), {
  ssr: false,
  loading: () => <Skeleton active style={{ padding: 16 }} />,
});

const CLUSTER = "__cluster__";
const RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 };
const SEVERITY_TONE: Record<Severity, Tone> = { high: "critical", medium: "warning", low: "info" };

type Layer = "live" | "recent" | "selector" | "redirect";
const LAYERS: { value: Layer; label: string; hint: string }[] = [
  { value: "live", label: "Live traffic", hint: "TCP connections that are open right now" },
  { value: "recent", label: "Recently closed", hint: "Connections the tracker saw in the last two minutes that have since closed" },
  { value: "selector", label: "Service → backend", hint: "Which pods each Service's selector picks" },
  { value: "redirect", label: "eBPF redirects", hint: "DNAT rules installed by the routing component" },
];

/**
 * Returns the previous value while `key` is unchanged, so live polls that change nothing
 * visible keep the same object and memoised children skip their render.
 */
function useStable<T>(value: T, key: string): T {
  const [kept, setKept] = useState({ key, value });
  if (kept.key !== key) {
    // Adjusting state during render (React's "previous render" pattern): no extra commit.
    setKept({ key, value });
    return value;
  }
  return kept.value;
}

const fmtUs = (us?: number) => (us == null ? "—" : us >= 1000 ? `${(us / 1000).toFixed(1)} ms` : `${Math.round(us)} µs`);

interface PodTarget {
  namespace: string;
  name: string;
  node: string;
}

function PodLogsView({ namespace, name }: { namespace: string; name: string }) {
  const logs = useQuery({ queryKey: ["pod-logs", namespace, name], queryFn: ({ signal }) => fetchPodLogs(namespace, name, signal), retry: false });
  if (logs.isLoading) return <Skeleton active paragraph={{ rows: 4 }} />;
  if (logs.error) return <ErrorState error={logs.error} />;
  const text = logs.data?.success ? logs.data.logs || "No logs available" : `Error: ${logs.data?.error ?? "unknown"}`;
  return (
    <pre style={{ margin: 0, padding: 10, maxHeight: 300, overflow: "auto", fontFamily: monoFamily, fontSize: 11, background: "rgba(128,128,128,0.1)", borderRadius: 4, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
      {text}
    </pre>
  );
}

const endpointName = (g: RouteGraph, id: string) => {
  const e = g.endpoints.get(id);
  if (!e) return id;
  if (e.kind === "host") return `${e.node} (host)`;
  if (e.kind === "service") return `${e.label} (svc)`;
  return e.label;
};

/** Keeps the parts of the graph the filters allow, and the routes whose both ends survive. */
function applyFilters(full: RouteGraph, view: string, namespaces: string[], layers: Set<Layer>) {
  const groups = view === CLUSTER ? full.groups : full.groups.filter((g) => g.name === view);
  const nsOk = (ns?: string) => namespaces.length === 0 || (!!ns && namespaces.includes(ns));
  const base = new Set<string>();
  for (const g of groups) {
    base.add(g.hostId);
    for (const p of g.pods) if (nsOk(full.endpoints.get(p)?.namespace)) base.add(p);
  }
  const wanted = (r: Route) =>
    r.kind === "traffic" ? layers.has(r.live > 0 ? "live" : "recent") : layers.has(r.kind === "selector" ? "selector" : "redirect");
  const lane = (id: string) => {
    const e = full.endpoints.get(id);
    return !!e && (e.kind === "external" || (e.kind === "service" && nsOk(e.namespace)));
  };
  const routes = full.routes.filter((r) => wanted(r) && (base.has(r.from) || lane(r.from)) && (base.has(r.to) || lane(r.to)) && (base.has(r.from) || base.has(r.to)));
  const visible = new Set(base);
  for (const r of routes) {
    visible.add(r.from);
    visible.add(r.to);
  }
  const graph: RouteGraph = { ...full, groups };
  return { graph, visible, routes };
}

export function TopologyView() {
  const { token } = theme.useToken();
  const [frozen, setFrozen] = useState<ClusterNode[] | null>(null);
  const paused = frozen !== null;
  const topo = useTopology();
  const sources = useRouteSources(paused);
  const restart = useRestartPod();
  const del = useDeletePod();

  const [view, setView] = useState<string>(CLUSTER);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [layers, setLayers] = useState<Layer[]>(["live", "redirect"]);
  const [showLabels, setShowLabels] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [hostPod, setHostPod] = useState<PodTarget | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [confirm, setConfirm] = useState<"restart" | "delete" | null>(null);
  const [advisor, setAdvisor] = useState(false);
  const { thresholds, save: saveThresholds } = useRecommendationThresholds();

  const liveNodes = topo.data?.nodes ?? [];
  const allNodes = frozen ?? liveNodes;

  const built = useMemo(
    () => buildRouteGraph({ nodes: allNodes, services: sources.services, connections: sources.connections, redirects: sources.redirects }),
    [allNodes, sources.services, sources.connections, sources.redirects],
  );
  // The tracker's last_seen moves on every poll; only rebuild the map when what it draws changes.
  const fullKey = useMemo(
    () =>
      JSON.stringify([
        built.groups.map((g) => [g.name, g.status, g.pods, g.hostPods.map((p) => `${p.namespace}/${p.name}:${p.status}`)]),
        [...built.endpoints.values()].map((e) => `${e.id}:${e.status ?? ""}:${e.members?.length ?? 0}`),
        built.routes.map((r) => `${r.id}:${r.live}:${r.flows}:${r.ports.join(",")}`),
      ]),
    [built],
  );
  const full = useStable(built, fullKey);
  const layerSet = useMemo(() => new Set(layers), [layers]);
  const fitKey = [
    view,
    namespaces.join(","),
    layers.join(","),
    full.groups.map((g) => `${g.name}:${g.pods.length}:${g.hostPods.length}`).join(","),
    [...full.endpoints.values()].filter((e) => e.kind === "service").length,
  ].join("|");
  const { graph, visible, routes } = useMemo(() => applyFilters(full, view, namespaces, layerSet), [full, view, namespaces, layerSet]);

  const recs = useRecommendations(thresholds, view === CLUSTER ? undefined : view);
  const findings = useMemo(() => {
    const out: Record<string, Severity> = {};
    for (const r of recs) {
      const k = `${r.namespace}/${r.pod}`;
      if (!out[k] || RANK[r.severity] > RANK[out[k]]) out[k] = r.severity;
    }
    return out;
  }, [recs]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = new Set<string>();
    if (!q) return out;
    for (const e of full.endpoints.values()) {
      const hay = [e.label, e.namespace, e.ip, ...(e.members ?? [])].filter(Boolean).join(" ").toLowerCase();
      if (hay.includes(q)) out.add(e.id);
    }
    return out;
  }, [query, full]);

  const metricNodes = useMetricsStore((s) => s.nodes);
  const rawChips = useMemo(() => {
    const out: Record<string, PodChips> = {};
    for (const m of Object.values(metricNodes)) {
      for (const [k, w] of Object.entries(m.pods ?? {})) {
        // Rounded to what the chip shows, so sub-display jitter does not re-render the map.
        const ns = w.dns_latency?.avg_latency_ns;
        out[k] = { dnsUs: ns != null ? Math.round(ns / 100_000) * 100 : undefined, retrans: w.tcp_metrics?.retransmissions };
      }
    }
    return out;
  }, [metricNodes]);
  const podChips = useStable(rawChips, JSON.stringify(rawChips));
  const podWire = (t: PodTarget) => Object.entries(metricNodes).find(([k, m]) => (m.node_name ?? k) === t.node)?.[1]?.pods?.[`${t.namespace}/${t.name}`];

  const select = useCallback((key: string | null) => {
    setSelected(key);
    setHostPod(null);
    setShowLogs(false);
  }, []);

  const selectedEndpoint: Endpoint | undefined = selected ? full.endpoints.get(selected) : undefined;
  const selectedGroup = selected?.startsWith("node:") ? full.groups.find((g) => `node:${g.name}` === selected) : undefined;
  const selectedRoute = selected?.startsWith("route:") ? full.routes.find((r) => r.id === selected.slice(6)) : undefined;
  const podTarget: PodTarget | null =
    selectedEndpoint?.kind === "pod" ? { namespace: selectedEndpoint.namespace ?? "", name: selectedEndpoint.label, node: selectedEndpoint.node ?? "" } : hostPod;
  const podRec = podTarget ? recs.find((r) => r.pod === podTarget.name && r.namespace === podTarget.namespace) : undefined;
  const wire = podTarget ? podWire(podTarget) : undefined;

  const focusMembers = selectedGroup ? new Set([selectedGroup.hostId, ...selectedGroup.pods]) : selected && !selectedRoute ? new Set([selected]) : null;
  const listRoutes = useMemo(() => {
    const list = routes.filter((r) => r.kind !== "selector" && (!focusMembers || focusMembers.has(r.from) || focusMembers.has(r.to)));
    return list.sort((a, b) => b.live - a.live || b.flows - a.flows);
    // focusMembers is derived from `selected`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routes, selected]);

  const liveTotal = routes.reduce((s, r) => s + (r.kind === "traffic" ? r.live : 0), 0);
  const trafficRoutes = routes.filter((r) => r.kind === "traffic").length;
  const podCount = graph.groups.reduce((s, g) => s + g.pods.length + g.hostPods.length, 0);
  const allPods = full.groups.flatMap((g) => [...g.hostPods.map((p) => p.status), ...g.pods.map((id) => full.endpoints.get(id)?.status ?? "")]);
  const stats = {
    nodes: full.groups.length,
    controlPlanes: full.groups.filter((g) => g.role === "control-plane" || g.role === "master").length,
    pods: allPods.length,
    running: allPods.filter((st) => st.toLowerCase() === "running").length,
    services: [...full.endpoints.values()].filter((e) => e.kind === "service").length,
    live: full.routes.reduce((s, r) => s + (r.kind === "traffic" ? r.live : 0), 0),
    warnings: recs.filter((r) => r.severity !== "high").length,
    critical: recs.filter((r) => r.severity === "high").length,
  };

  const showRecommendation = (r: Recommendation) => {
    if (!r.node) return;
    setView(r.node);
    setNamespaces([]);
    const id = `pod:${r.namespace}/${r.pod}`;
    if (full.endpoints.has(id)) select(id);
    else {
      select(`host:${r.node}`);
      setHostPod({ namespace: r.namespace, name: r.pod, node: r.node });
    }
    setAdvisor(false);
  };

  const streamLabel = paused ? "Paused" : sources.flowsError ? "Flows unavailable" : topo.streamStatus === "live" ? "Live" : "Polling";
  const streamTone: Tone = paused ? "warning" : sources.flowsError ? "critical" : topo.streamStatus === "live" ? "success" : "neutral";

  const routeRow = (r: Route) => {
    const colour = r.kind === "redirect" ? "#f97316" : r.live > 0 ? token.colorPrimary : token.colorTextDescription;
    const isSel = selected === `route:${r.id}`;
    return (
      <div
        key={r.id}
        role="button"
        tabIndex={0}
        onMouseEnter={() => hoverEnter(`route:${r.id}`)}
        onMouseLeave={hoverLeave}
        onClick={() => select(isSel ? null : `route:${r.id}`)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && select(`route:${r.id}`)}
        style={{
          padding: "8px 10px",
          borderRadius: 6,
          cursor: "pointer",
          background: isSel ? token.colorPrimaryBg : undefined,
          borderLeft: `3px solid ${colour}`,
          marginBottom: 4,
        }}
      >
        <Flex align="center" gap={6} style={{ fontSize: 12.5, minWidth: 0 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>{endpointName(full, r.from)}</span>
          {r.bidirectional ? <SwapOutlined style={{ color: token.colorTextTertiary, flexShrink: 0 }} /> : <ArrowRightOutlined style={{ color: token.colorTextTertiary, flexShrink: 0 }} />}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>{endpointName(full, r.to)}</span>
        </Flex>
        <Flex gap={10} style={{ fontSize: 11.5, color: token.colorTextDescription, marginTop: 2 }} wrap>
          {r.kind === "redirect" ? (
            <span>redirect :{r.ports[0]} → :{r.ports[1]}</span>
          ) : (
            <>
              {r.live > 0 ? <span style={{ color: colour, fontWeight: 600 }}>{r.live} live</span> : <span>closed</span>}
              <span>{r.flows} flows</span>
              <span style={{ fontFamily: monoFamily }}>{r.ports.slice(0, 3).map(portLabel).join(", ")}{r.ports.length > 3 ? ` +${r.ports.length - 3}` : ""}</span>
            </>
          )}
        </Flex>
      </div>
    );
  };

  return (
    <>
      <PageHeader
        title="Topology"
        note={`${graph.groups.length} ${graph.groups.length === 1 ? "node" : "nodes"} · ${podCount} pods · ${trafficRoutes} traffic routes · ${liveTotal} live connections`}
        extra={
          <>
            <StatusText tone={streamTone} label={streamLabel} />
            <Select
              value={view}
              onChange={(v) => {
                setView(v);
                select(null);
              }}
              style={{ width: 230 }}
              options={[{ value: CLUSTER, label: "Cluster view: all nodes" }, ...allNodes.map((n) => ({ value: n.name, label: n.ip ? `${n.name} (${n.ip})` : n.name }))]}
            />
            <Input.Search allowClear placeholder="Find pod, service, IP" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: 200 }} />
            <Button icon={paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />} onClick={() => setFrozen(paused ? null : liveNodes)}>
              {paused ? "Resume" : "Pause"}
            </Button>
            <Badge count={recs.length} size="small" offset={[-4, 4]}>
              <Button icon={<ThunderboltOutlined />} onClick={() => setAdvisor(true)}>Pod recommendations</Button>
            </Badge>
          </>
        }
      />

      <StatCards stats={stats} loading={topo.isLoading} />

      <Flex
        align="center"
        gap={16}
        wrap
        style={{ marginBottom: 12, padding: "8px 12px", borderRadius: token.borderRadius, border: `1px solid ${token.colorBorderSecondary}`, background: token.colorBgContainer }}
      >
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>Show</Typography.Text>
        <Checkbox.Group
          value={layers}
          onChange={(v) => setLayers(v as Layer[])}
          options={LAYERS.map((l) => ({ value: l.value, label: <Tooltip title={l.hint}>{l.label}</Tooltip> }))}
        />
        <Select
          mode="multiple"
          allowClear
          maxTagCount="responsive"
          placeholder="All namespaces"
          value={namespaces}
          onChange={setNamespaces}
          style={{ minWidth: 220, flex: "0 1 320px" }}
          options={full.namespaces.map((n) => ({ value: n, label: n }))}
        />
        <Space size={6}>
          <Switch size="small" checked={showLabels} onChange={setShowLabels} />
          <Typography.Text style={{ fontSize: 13 }}>Route labels</Typography.Text>
        </Space>
        {sources.reportingNode && (
          <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: "auto" }}>
            Traffic as seen by the daemon on <strong>{sources.reportingNode}</strong>
          </Typography.Text>
        )}
      </Flex>

      {topo.isError && !topo.data ? (
        <ErrorState error={topo.error} onRetry={() => topo.refetch()} />
      ) : (
        <div className="tp-layout">
          <style>{`
            .tp-layout{display:grid;grid-template-columns:minmax(0,1fr) 350px;gap:16px}
            .tp-layout>.tp-map,.tp-layout>.tp-side{height:calc(100vh - 286px);min-height:520px}
            @media (max-width:1200px){.tp-layout{grid-template-columns:minmax(0,1fr) 300px}}
            @media (max-width:992px){
              .tp-layout{grid-template-columns:1fr}
              .tp-layout>.tp-map{height:68vh;min-height:420px}
              .tp-layout>.tp-side{height:auto;min-height:0;max-height:70vh}
            }
          `}</style>
          <div className="tp-map" style={{ border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG, overflow: "hidden", background: token.colorBgContainer, minWidth: 0 }}>
            {topo.isLoading ? (
              <Skeleton active style={{ padding: 16 }} />
            ) : graph.groups.length === 0 ? (
              <Empty style={{ marginTop: 80 }} description="No topology reported" />
            ) : (
              <RouteMap
                graph={graph}
                visible={visible}
                routes={routes}
                selected={selected}
                findings={findings}
                animate={!paused}
                showLabels={showLabels}
                matches={matches}
                podChips={podChips}
                hubTitle="Kubernetes cluster"
                hubSubtitle={`${graph.groups.length} nodes · ${podCount} pods · ${liveTotal} live connections`}
                fitKey={fitKey}
                onSelect={select}
              />
            )}
          </div>

          <div
            className="tp-side"
            style={{
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
              background: token.colorBgContainer,
              overflow: "hidden",
            }}
          >
            <div style={{ padding: 12, borderBottom: selected ? `1px solid ${token.colorBorderSecondary}` : undefined, overflowY: "auto", maxHeight: "60%", flexShrink: 0 }}>
              {!selected && (
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  Hover anything to trace its routes. Click a node, pod, service or route for details. Moving dots are connections open right now.
                </Typography.Text>
              )}

              {selectedGroup && (
                <Descriptions
                  title={selectedGroup.name}
                  column={1}
                  size="small"
                  items={[
                    { key: "s", label: "Status", children: <StatusText tone={selectedGroup.status.toLowerCase() === "ready" ? "success" : "warning"} label={selectedGroup.status} /> },
                    { key: "r", label: "Role", children: selectedGroup.role ?? "—" },
                    { key: "ip", label: "IP", children: <span style={{ fontFamily: monoFamily }}>{selectedGroup.ip ?? "—"}</span> },
                    { key: "p", label: "Pods", children: `${selectedGroup.pods.length} on pod network · ${selectedGroup.hostPods.length} on host network` },
                  ]}
                />
              )}

              {selectedEndpoint?.kind === "host" && (
                <>
                  <Descriptions
                    title={`${selectedEndpoint.node} · host network`}
                    column={1}
                    size="small"
                    items={[{ key: "ip", label: "Node IP", children: <span style={{ fontFamily: monoFamily }}>{selectedEndpoint.ip ?? "—"}</span> }]}
                  />
                  <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "6px 0" }}>
                    These pods share the node&apos;s IP, so traffic can only be traced to the node, not to one of them. Pick a pod for its metrics and actions.
                  </Typography.Paragraph>
                  <Flex vertical gap={2}>
                    {(full.groups.find((g) => g.hostId === selectedEndpoint.id)?.hostPods ?? []).map((p) => {
                      const active = hostPod?.name === p.name && hostPod.namespace === p.namespace;
                      return (
                        <Button
                          key={`${p.namespace}/${p.name}`}
                          type={active ? "primary" : "text"}
                          size="small"
                          onClick={() => {
                            setHostPod(active ? null : { namespace: p.namespace, name: p.name, node: selectedEndpoint.node ?? "" });
                            setShowLogs(false);
                          }}
                          style={{ justifyContent: "flex-start", textAlign: "left" }}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{p.name}</span>
                          <Typography.Text type="secondary" style={{ fontSize: 11, marginLeft: "auto" }}>{p.namespace}</Typography.Text>
                        </Button>
                      );
                    })}
                  </Flex>
                </>
              )}

              {selectedEndpoint?.kind === "service" && (
                <Descriptions
                  title={selectedEndpoint.label}
                  column={1}
                  size="small"
                  items={[
                    { key: "ns", label: "Namespace", children: selectedEndpoint.namespace },
                    { key: "ip", label: "ClusterIP", children: <span style={{ fontFamily: monoFamily }}>{selectedEndpoint.ip && selectedEndpoint.ip !== "None" ? selectedEndpoint.ip : "headless"}</span> },
                    { key: "b", label: "Backends", children: (selectedEndpoint.members ?? []).map((m) => endpointName(full, m)).join(", ") || "none: the selector matches no pod" },
                  ]}
                />
              )}

              {selectedEndpoint?.kind === "external" && (
                <Descriptions
                  title={selectedEndpoint.label}
                  column={1}
                  size="small"
                  items={[{ key: "w", label: "What", children: "An address outside the known pods, nodes and services" }]}
                />
              )}

              {selectedRoute && (
                <Descriptions
                  title={`${endpointName(full, selectedRoute.from)} → ${endpointName(full, selectedRoute.to)}`}
                  column={1}
                  size="small"
                  items={[
                    { key: "k", label: "Kind", children: selectedRoute.kind === "traffic" ? "TCP traffic" : selectedRoute.kind === "selector" ? "Service selector" : "eBPF redirect" },
                    ...(selectedRoute.kind === "traffic"
                      ? [
                          { key: "l", label: "Open now", children: <StatusText tone={selectedRoute.live ? "success" : "neutral"} label={`${selectedRoute.live} connections`} /> },
                          { key: "f", label: "Seen (2 min)", children: `${selectedRoute.flows} connections` },
                          { key: "p", label: "Ports", children: <span style={{ fontFamily: monoFamily }}>{selectedRoute.ports.map(portLabel).join(", ") || "—"}</span> },
                          { key: "b", label: "Reverse traffic", children: selectedRoute.bidirectional ? "yes" : "no" },
                          { key: "t", label: "Last seen", children: selectedRoute.lastSeen ? new Date(selectedRoute.lastSeen).toLocaleTimeString() : "—" },
                          ...(selectedRoute.srttUs ? [{ key: "r", label: "Max RTT", children: fmtUs(selectedRoute.srttUs) }] : []),
                        ]
                      : selectedRoute.kind === "redirect"
                        ? [{ key: "p", label: "Rewrite", children: <span style={{ fontFamily: monoFamily }}>:{selectedRoute.ports[0]} → :{selectedRoute.ports[1]}</span> }]
                        : []),
                  ]}
                />
              )}

              {podTarget && (
                <div style={{ marginTop: selectedEndpoint?.kind === "host" ? 12 : 0 }}>
                  <Descriptions
                    title={<span style={{ wordBreak: "break-all" }}>{podTarget.name}</span>}
                    column={1}
                    size="small"
                    items={[
                      { key: "ns", label: "Namespace", children: podTarget.namespace },
                      { key: "n", label: "Node", children: podTarget.node },
                      ...(selectedEndpoint?.kind === "pod"
                        ? [
                            { key: "s", label: "Status", children: <StatusText tone={(selectedEndpoint.status ?? "").toLowerCase() === "running" ? "success" : "warning"} label={selectedEndpoint.status ?? "—"} /> },
                            { key: "ip", label: "IP", children: <span style={{ fontFamily: monoFamily }}>{selectedEndpoint.ip ?? "—"}</span> },
                          ]
                        : []),
                    ]}
                  />
                  {wire ? (
                    <Descriptions
                      style={{ marginTop: 8 }}
                      title="eBPF metrics"
                      column={1}
                      size="small"
                      items={[
                        { key: "dns", label: "DNS latency", children: fmtUs(wire.dns_latency?.avg_latency_ns != null ? wire.dns_latency.avg_latency_ns / 1000 : undefined) },
                        { key: "re", label: "TCP retransmissions", children: wire.tcp_metrics?.retransmissions ?? 0 },
                        { key: "pl", label: "Packet loss", children: wire.tcp_metrics?.packet_loss ?? 0 },
                        { key: "cpu", label: "CPU sched latency", children: fmtUs(wire.sched_latency?.avg_runqueue_latency_us) },
                      ]}
                    />
                  ) : (
                    <Typography.Paragraph type="secondary" style={{ margin: "8px 0 0", fontSize: 12 }}>No eBPF metrics reported for this pod yet.</Typography.Paragraph>
                  )}
                  {podRec && (
                    <div style={{ marginTop: 8, fontSize: 13 }}>
                      <StatusText tone={SEVERITY_TONE[podRec.severity]} label={podRec.issues.join(", ")} />
                      <div style={{ marginTop: 4 }}><strong>{podRec.action}.</strong> {podRec.advice}</div>
                    </div>
                  )}
                  <Space style={{ marginTop: 8 }}>
                    <Button size="small" icon={<FileTextOutlined />} onClick={() => setShowLogs((v) => !v)}>{showLogs ? "Hide logs" : "Logs"}</Button>
                    <Button size="small" danger icon={<ReloadOutlined />} loading={restart.isPending} onClick={() => setConfirm("restart")}>Restart</Button>
                    <Button size="small" danger icon={<DeleteOutlined />} loading={del.isPending} onClick={() => setConfirm("delete")}>Delete</Button>
                  </Space>
                  {showLogs && <div style={{ marginTop: 10 }}><PodLogsView namespace={podTarget.namespace} name={podTarget.name} /></div>}
                </div>
              )}
            </div>

            {!selectedRoute && (
              <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
                <Flex align="center" justify="space-between" style={{ padding: "10px 12px 6px" }}>
                  <Typography.Text strong>{selected ? "Routes through this" : "Routes"} <Typography.Text type="secondary">({listRoutes.length})</Typography.Text></Typography.Text>
                  {liveTotal > 0 && <StatusText tone="success" label={`${liveTotal} live`} />}
                </Flex>
                <div style={{ flex: 1, overflowY: "auto", padding: "0 8px 8px" }}>
                  {listRoutes.length === 0 ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={layers.includes("live") || layers.includes("recent") ? "No traffic seen yet" : "Traffic layers are hidden"} />
                  ) : (
                    listRoutes.map(routeRow)
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirm !== null}
        destructive
        title={confirm === "delete" ? "Delete pod?" : "Restart pod?"}
        confirmLabel={confirm === "delete" ? "Delete" : "Restart"}
        description={
          podTarget &&
          (confirm === "delete" ? (
            <>Kubernetes will delete <strong>{podTarget.name}</strong> ({podTarget.namespace}). If no controller manages it, it will not come back.</>
          ) : (
            <>Kubernetes will delete <strong>{podTarget.name}</strong> ({podTarget.namespace}) and recreate it.</>
          ))
        }
        loading={restart.isPending || del.isPending}
        onConfirm={() => {
          if (podTarget) {
            const t = { namespace: podTarget.namespace, name: podTarget.name };
            if (confirm === "delete") del.mutate(t, { onSuccess: (r) => r.success && select(null) });
            else restart.mutate(t);
          }
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      />
      <RecommendationsDrawer open={advisor} onClose={() => setAdvisor(false)} recommendations={recs} thresholds={thresholds} onSaveThresholds={saveThresholds} onSelectPod={showRecommendation} />
    </>
  );
}

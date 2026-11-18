import type { ClusterNode, ClusterPod, ClusterService, DnatEntry, TrackedConnection } from "@/types/cluster";

/**
 * Turns Kubernetes placement plus the daemon's TCP flows into a route map.
 *
 * Endpoints:
 *  - pod      a pod on the pod network (its own IP)
 *  - host     a node's host network: the node IP, every hostNetwork pod on it (they all share
 *             that IP, so they cannot be told apart), and Cilium's per-node host address
 *  - service  a ClusterIP service
 *  - external anything else
 */

export type EndpointKind = "pod" | "host" | "service" | "external";
export type RouteKind = "traffic" | "selector" | "redirect";

export interface Endpoint {
  id: string;
  kind: EndpointKind;
  label: string;
  namespace?: string;
  node?: string;
  ip?: string;
  status?: string;
  /** host: pods sharing the node IP. service: backend endpoint ids. */
  members?: string[];
}

export interface Route {
  id: string;
  kind: RouteKind;
  from: string;
  to: string;
  /** Service-side ports (ephemeral client ports dropped). */
  ports: number[];
  flows: number;
  /** Flows still ESTABLISHED. */
  live: number;
  bidirectional: boolean;
  lastSeen: number;
  srttUs: number;
}

export interface NodeGroup {
  name: string;
  ip?: string;
  role?: string;
  status: string;
  hostId: string;
  hostPods: ClusterPod[];
  pods: string[];
}

export interface RouteGraph {
  groups: NodeGroup[];
  endpoints: Map<string, Endpoint>;
  routes: Route[];
  namespaces: string[];
}

export interface GraphInput {
  nodes: ClusterNode[];
  services: ClusterService[];
  connections: TrackedConnection[];
  redirects: DnatEntry[];
}

export const podId = (ns: string, name: string) => `pod:${ns}/${name}`;
export const hostId = (node: string) => `host:${node}`;
export const svcId = (ns: string, name: string) => `svc:${ns}/${name}`;
export const extId = (ip: string) => `ext:${ip}`;

const WELL_KNOWN: Record<number, string> = {
  53: "dns",
  80: "http",
  443: "https",
  2379: "etcd",
  2380: "etcd-peer",
  4240: "cilium-health",
  4244: "hubble",
  4245: "hubble-relay",
  6443: "kube-api",
  8080: "http-alt",
  8181: "dns-ready",
  9090: "metrics",
  9100: "node-exporter",
  9879: "cilium-agent",
  9962: "cilium-metrics",
  9964: "envoy-metrics",
  10250: "kubelet",
  10257: "controller-mgr",
  10259: "scheduler",
  27017: "mongodb",
};

export const portName = (port: number) => WELL_KNOWN[port];
export const portLabel = (port: number) => (WELL_KNOWN[port] ? `${WELL_KNOWN[port]} :${port}` : `:${port}`);

const prefix24 = (ip: string) => ip.split(".").slice(0, 3).join(".");
const isIPv4 = (ip: string) => /^\d+\.\d+\.\d+\.\d+$/.test(ip);

const swap16 = (p: number) => ((p & 0xff) << 8) | ((p >> 8) & 0xff);

/**
 * Daemons built before the tcp_metrics.c fix report source ports byte-swapped (8080 arrives
 * as 36895). Undo that when only the swapped value is a known service port.
 */
export const normaliseSourcePort = (p: number) => (!(p in WELL_KNOWN) && swap16(p) in WELL_KNOWN ? swap16(p) : p);

/** True when the flow was captured on the reply half (server → client). */
function serverIsSource(sport: number, dport: number): boolean {
  const s = sport in WELL_KNOWN;
  const d = dport in WELL_KNOWN;
  if (s !== d) return s;
  return sport > 0 && sport < dport;
}

export function buildRouteGraph({ nodes, services, connections, redirects }: GraphInput): RouteGraph {
  const endpoints = new Map<string, Endpoint>();
  const byIp = new Map<string, string>();
  const prefixOwner = new Map<string, string>();
  const groups: NodeGroup[] = [];
  const nodeIps = new Set(nodes.map((n) => n.ip).filter(Boolean) as string[]);

  for (const n of nodes) {
    const hid = hostId(n.name);
    const hostPods: ClusterPod[] = [];
    const pods: string[] = [];
    const sorted = [...(n.pods ?? [])].sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
    for (const p of sorted) {
      // hostNetwork pods report the node address; they belong to the host endpoint.
      if (!p.ip || p.ip === n.ip || nodeIps.has(p.ip)) {
        hostPods.push({ ...p, node: n.name });
        continue;
      }
      const id = podId(p.namespace, p.name);
      endpoints.set(id, { id, kind: "pod", label: p.name, namespace: p.namespace, node: n.name, ip: p.ip, status: p.status });
      byIp.set(p.ip, id);
      pods.push(id);
      const pre = prefix24(p.ip);
      const owner = prefixOwner.get(pre);
      prefixOwner.set(pre, owner && owner !== n.name ? "" : n.name);
    }
    endpoints.set(hid, {
      id: hid,
      kind: "host",
      label: `${n.name} host`,
      node: n.name,
      ip: n.ip,
      status: n.status,
      members: hostPods.map((p) => `${p.namespace}/${p.name}`),
    });
    if (n.ip) byIp.set(n.ip, hid);
    groups.push({ name: n.name, ip: n.ip, role: n.role, status: n.status, hostId: hid, hostPods, pods });
  }

  for (const s of services) {
    if (s.namespace === "default" && s.name === "kubernetes") continue;
    const id = svcId(s.namespace, s.name);
    const members = new Set<string>();
    for (const p of s.pods ?? []) {
      const pid = podId(p.namespace, p.name);
      if (endpoints.has(pid)) members.add(pid);
      else {
        const owner = groups.find((g) => g.hostPods.some((h) => h.namespace === p.namespace && h.name === p.name));
        if (owner) members.add(owner.hostId);
      }
    }
    endpoints.set(id, { id, kind: "service", label: s.name, namespace: s.namespace, ip: s.cluster_ip, members: [...members] });
    if (s.cluster_ip && s.cluster_ip !== "None") byIp.set(s.cluster_ip, id);
  }

  // Cilium's host address sits in each node's pod CIDR but belongs to no pod. If exactly one
  // node has no pod-network pods and exactly one unclaimed /24 shows up in the flows, pair them.
  const unclaimed = new Set<string>();
  for (const c of connections) {
    for (const ip of [c.source_ip, c.dest_ip]) {
      if (!byIp.has(ip) && isIPv4(ip) && !prefixOwner.has(prefix24(ip)) && [...prefixOwner.keys()].some((k) => k.split(".").slice(0, 2).join(".") === ip.split(".").slice(0, 2).join("."))) {
        unclaimed.add(prefix24(ip));
      }
    }
  }
  const owned = new Set(prefixOwner.values());
  const bare = groups.filter((g) => !owned.has(g.name));
  const [onlyPrefix] = [...unclaimed];
  const [onlyBare] = bare;
  if (unclaimed.size === 1 && bare.length === 1 && onlyPrefix && onlyBare) prefixOwner.set(onlyPrefix, onlyBare.name);

  const resolve = (ip: string, daemonPod: string): string => {
    const known = byIp.get(ip);
    if (known) return known;
    const owner = prefixOwner.get(prefix24(ip));
    if (owner) return hostId(owner);
    // Trust the daemon's pod name only for pod-network addresses we have not seen yet.
    if (daemonPod) {
      const slash = daemonPod.indexOf("/");
      const id = podId(daemonPod.slice(0, slash), daemonPod.slice(slash + 1));
      if (endpoints.has(id)) return id;
    }
    const id = extId(ip);
    if (!endpoints.has(id)) endpoints.set(id, { id, kind: "external", label: ip, ip });
    return id;
  };

  const routes: Route[] = [];

  for (const s of endpoints.values()) {
    if (s.kind !== "service") continue;
    for (const m of s.members ?? []) {
      routes.push({ id: `selector|${s.id}|${m}`, kind: "selector", from: s.id, to: m, ports: [], flows: 0, live: 0, bidirectional: false, lastSeen: 0, srttUs: 0 });
    }
  }

  // Routes are client → server. The tracker sees both halves of a connection, so the server
  // side is found from the port: a well-known port wins, otherwise the lower one.
  const traffic = new Map<string, Route>();
  for (const c of connections) {
    let a = resolve(c.source_ip, c.source_pod);
    let b = resolve(c.dest_ip, c.dest_pod);
    if (a === b) continue;
    const sport = normaliseSourcePort(c.source_port);
    let port = c.dest_port;
    if (serverIsSource(sport, c.dest_port)) {
      [a, b] = [b, a];
      port = sport;
    }
    if (a.startsWith("ext:") && b.startsWith("ext:")) continue;
    const key = `${a}|${b}`;
    let r = traffic.get(key);
    if (!r) {
      r = { id: `traffic|${key}`, kind: "traffic", from: a, to: b, ports: [], flows: 0, live: 0, bidirectional: false, lastSeen: 0, srttUs: 0 };
      traffic.set(key, r);
    }
    if (!r.ports.includes(port)) r.ports.push(port);
    r.flows += 1;
    if (c.is_established) r.live += 1;
    r.lastSeen = Math.max(r.lastSeen, Date.parse(c.last_seen) || 0);
    r.srttUs = Math.max(r.srttUs, c.last_srtt_us || 0);
  }
  for (const r of traffic.values()) {
    r.bidirectional = traffic.has(`${r.to}|${r.from}`);
    r.ports.sort((x, y) => (x in WELL_KNOWN ? 0 : 1) - (y in WELL_KNOWN ? 0 : 1) || x - y);
    routes.push(r);
  }

  for (const d of redirects) {
    const from = resolve(d.service_ip, "");
    const to = resolve(d.target_ip, "");
    if (from === to) continue;
    routes.push({ id: `redirect|${from}:${d.service_port}|${to}:${d.target_port}`, kind: "redirect", from, to, ports: [d.service_port, d.target_port], flows: 0, live: 0, bidirectional: false, lastSeen: 0, srttUs: 0 });
  }

  const namespaces = [
    ...new Set([
      ...[...endpoints.values()].map((e) => e.namespace).filter(Boolean),
      ...groups.flatMap((g) => g.hostPods.map((p) => p.namespace)),
    ] as string[]),
  ].sort();

  return { groups, endpoints, routes, namespaces };
}

/** Endpoints and routes touching `focus` (one hop), for highlighting. */
export function neighbourhood(graph: RouteGraph, focus: string | null) {
  const ids = new Set<string>();
  const routeIds = new Set<string>();
  if (!focus) return { ids, routeIds };
  ids.add(focus);
  if (focus.startsWith("route:")) {
    const r = graph.routes.find((x) => x.id === focus.slice(6));
    if (r) {
      routeIds.add(r.id);
      ids.add(r.from);
      ids.add(r.to);
    }
    return { ids, routeIds };
  }
  const group = focus.startsWith("node:") ? graph.groups.find((g) => `node:${g.name}` === focus) : undefined;
  const members = new Set(group ? [group.hostId, ...group.pods] : [focus]);
  members.forEach((m) => ids.add(m));
  for (const r of graph.routes) {
    if (members.has(r.from) || members.has(r.to)) {
      routeIds.add(r.id);
      ids.add(r.from);
      ids.add(r.to);
    }
  }
  return { ids, routeIds };
}

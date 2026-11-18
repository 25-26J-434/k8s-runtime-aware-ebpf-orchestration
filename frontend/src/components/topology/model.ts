import type { ClusterTopology, DNATEntry, Service, TrackedConnection } from '../../types/api';
import type { ClusterHealthResponse, UnifiedMetricsResponse } from '../../types/health';
import { podStatus, type Tone } from '../health/podStatus';

export type { Tone };

export type EntityKind = 'pod' | 'service' | 'external' | 'node';
export type RouteKind = 'service' | 'tcp' | 'redirect';

export interface PodLiveMetrics {
    dnsAvgUs: number;
    dnsMaxUs: number;
    dnsEvents: number;
    srttUs: number;
    retransmissions: number;
    packetLoss: number;
    badHandshakes: number;
    tcpEvents: number;
    runqueueAvgUs: number;
    runqueueMaxUs: number;
    cpuStarvation: number;
}

export interface PodEntity {
    kind: 'pod';
    id: string; // namespace/name
    name: string;
    namespace: string;
    node: string;
    ip: string;
    phase: string;
    tone: Tone;
    statusLabel: string;
    ready?: boolean;
    restarts?: number;
    healthReasons?: string[];
    app?: string;
    metrics?: PodLiveMetrics;
}

export interface ServiceEntity {
    kind: 'service';
    id: string; // svc:namespace/name
    name: string;
    namespace: string;
    clusterIp: string;
    type: string;
    backendIds: string[];
}

export interface ExternalEntity {
    kind: 'external';
    id: string; // ext:<ip or pod key>
    label: string;
    ip: string;
}

export interface NodeEntity {
    kind: 'node';
    id: string; // node name
    name: string;
    ip: string;
    role: string;
    status: string;
    tone: Tone;
    freshness?: string;
    kernel?: string;
    os?: string;
    podIds: string[];
}

export type MapEntity = PodEntity | ServiceEntity | ExternalEntity | NodeEntity;

export interface MapRoute {
    id: string;
    kind: RouteKind;
    from: string;
    to: string;
    /** Destination ports seen on this route. */
    ports: number[];
    /** Distinct TCP flows aggregated into this route. */
    flows: number;
    events: number;
    srttUs: number;
    minRttUs: number;
    established: boolean;
    bidirectional: boolean;
    states: string[];
}

export interface ClusterGraph {
    nodes: NodeEntity[];
    pods: Map<string, PodEntity>;
    services: Map<string, ServiceEntity>;
    externals: Map<string, ExternalEntity>;
    routes: MapRoute[];
    namespaces: string[];
}

export interface GraphInputs {
    topology: ClusterTopology | null;
    services: Service[];
    connections: TrackedConnection[];
    redirects: DNATEntry[];
    health?: ClusterHealthResponse;
    metricsByNode: Record<string, UnifiedMetricsResponse>;
}

export const podId = (namespace: string, name: string) => `${namespace}/${name}`;
export const serviceId = (namespace: string, name: string) => `svc:${namespace}/${name}`;
export const externalId = (ip: string) => `ext:${ip}`;

const EMPTY_GRAPH: ClusterGraph = {
    nodes: [],
    pods: new Map(),
    services: new Map(),
    externals: new Map(),
    routes: [],
    namespaces: [],
};

function toneFromPhase(phase: string): { tone: Tone; label: string } {
    switch (phase) {
        case 'Running':
            return { tone: 'ok', label: 'Running' };
        case 'Succeeded':
            return { tone: 'idle', label: 'Completed' };
        case 'Pending':
            return { tone: 'warn', label: 'Pending' };
        case 'Failed':
        case 'Unknown':
            return { tone: 'crit', label: phase };
        default:
            return { tone: 'warn', label: phase || 'Unknown' };
    }
}

function nodeTone(status: string, healthy?: boolean, freshness?: string): Tone {
    if (freshness === 'offline') return 'crit';
    if (healthy === false) return 'crit';
    if (freshness === 'stale') return 'warn';
    if (status === 'NotReady') return 'crit';
    return 'ok';
}

const ROLE_ORDER: Record<string, number> = { 'control-plane': 0, master: 0, worker: 1 };

function collectPodMetrics(metricsByNode: Record<string, UnifiedMetricsResponse>): Map<string, PodLiveMetrics> {
    const out = new Map<string, PodLiveMetrics>();
    for (const nodeMetrics of Object.values(metricsByNode)) {
        for (const [key, raw] of Object.entries(nodeMetrics?.pods ?? {})) {
            const dns = raw.dns_latency ?? {};
            const tcp = raw.tcp_metrics ?? {};
            const sched = raw.sched_latency ?? {};
            out.set(key, {
                dnsAvgUs: (dns.avg_latency_ns ?? 0) / 1000,
                dnsMaxUs: (dns.max_latency_ns ?? 0) / 1000,
                dnsEvents: dns.total_events ?? 0,
                srttUs: tcp.avg_srtt_us ?? 0,
                retransmissions: tcp.retransmissions ?? 0,
                packetLoss: tcp.packet_loss ?? 0,
                badHandshakes: tcp.bad_handshakes ?? 0,
                tcpEvents: tcp.total_events ?? 0,
                runqueueAvgUs: sched.avg_runqueue_latency_us ?? 0,
                runqueueMaxUs: sched.max_runqueue_latency_us ?? 0,
                cpuStarvation: sched.cpu_starvation_count ?? 0,
            });
        }
    }
    return out;
}

/**
 * Builds the map model: Kubernetes placement (nodes → pods), the service layer, and the
 * routes between them from three sources: service selectors, live TCP flows and DNAT redirects.
 */
export function buildGraph(inputs: GraphInputs): ClusterGraph {
    const { topology, services, connections, redirects, health, metricsByNode } = inputs;
    if (!topology?.nodes?.length) return EMPTY_GRAPH;

    const pods = new Map<string, PodEntity>();
    const svcMap = new Map<string, ServiceEntity>();
    const externals = new Map<string, ExternalEntity>();
    const byIp = new Map<string, string>();
    const podMetrics = collectPodMetrics(metricsByNode);

    // Health stream gives readiness and restart counts that the topology snapshot lacks.
    const healthPods = new Map<string, { tone: Tone; label: string; ready: boolean; restarts: number; reasons?: string[] }>();
    for (const node of Object.values(health?.nodes ?? {})) {
        for (const pod of node.pods ?? []) {
            const status = podStatus(pod);
            healthPods.set(podId(pod.namespace, pod.name), {
                tone: status.tone,
                label: status.label,
                ready: pod.ready,
                restarts: pod.restart_count,
                reasons: pod.health_reasons,
            });
        }
    }
    const healthNodes = new Map(Object.values(health?.nodes ?? {}).map((n) => [n.node_name, n]));

    const nodes: NodeEntity[] = [...topology.nodes]
        .sort((a, b) => (ROLE_ORDER[a.role ?? 'worker'] ?? 1) - (ROLE_ORDER[b.role ?? 'worker'] ?? 1) || a.name.localeCompare(b.name))
        .map((node) => {
            const nodeHealth = healthNodes.get(node.name);
            const podIds: string[] = [];
            const sortedPods = [...(node.pods ?? [])].sort(
                (a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name),
            );
            for (const pod of sortedPods) {
                const id = podId(pod.namespace, pod.name);
                const fromHealth = healthPods.get(id);
                const fallback = toneFromPhase(pod.status);
                pods.set(id, {
                    kind: 'pod',
                    id,
                    name: pod.name,
                    namespace: pod.namespace,
                    node: node.name,
                    ip: pod.ip,
                    phase: pod.status,
                    tone: fromHealth?.tone ?? fallback.tone,
                    statusLabel: fromHealth?.label ?? fallback.label,
                    ready: fromHealth?.ready,
                    restarts: fromHealth?.restarts,
                    healthReasons: fromHealth?.reasons,
                    app: pod.service || pod.labels?.app,
                    metrics: podMetrics.get(id),
                });
                if (pod.ip) byIp.set(pod.ip, id);
                podIds.push(id);
            }
            return {
                kind: 'node',
                id: node.name,
                name: node.name,
                ip: node.ip ?? nodeHealth?.node_ip ?? '',
                role: node.role ?? 'worker',
                status: node.status,
                tone: nodeTone(node.status, nodeHealth?.healthy, nodeHealth?.freshness),
                freshness: nodeHealth?.freshness,
                kernel: node.kernel_version,
                os: node.os_image,
                podIds,
            };
        });

    for (const svc of services) {
        // The API server service has no selector; the backend then matches every pod in the namespace.
        if (svc.namespace === 'default' && svc.name === 'kubernetes') continue;
        const id = serviceId(svc.namespace, svc.name);
        const backendIds = (svc.pods ?? [])
            .map((p) => podId(p.namespace, p.name))
            .filter((pid) => pods.has(pid));
        svcMap.set(id, {
            kind: 'service',
            id,
            name: svc.name,
            namespace: svc.namespace,
            clusterIp: svc.cluster_ip,
            type: svc.type,
            backendIds,
        });
        if (svc.cluster_ip && svc.cluster_ip !== 'None') byIp.set(svc.cluster_ip, id);
    }

    const resolve = (podKey: string, ip: string): string => {
        if (podKey && pods.has(podKey)) return podKey;
        const known = byIp.get(ip);
        if (known) return known;
        const label = podKey ? podKey.split('/').pop() ?? podKey : ip;
        const id = externalId(podKey || ip);
        if (!externals.has(id)) externals.set(id, { kind: 'external', id, label, ip });
        return id;
    };

    const routes: MapRoute[] = [];

    for (const svc of svcMap.values()) {
        for (const pid of svc.backendIds) {
            routes.push({
                id: `service:${svc.id}>${pid}`,
                kind: 'service',
                from: svc.id,
                to: pid,
                ports: [],
                flows: 0,
                events: 0,
                srttUs: 0,
                minRttUs: 0,
                established: true,
                bidirectional: false,
                states: [],
            });
        }
    }

    // Aggregate flows per unordered endpoint pair; direction is kept from the first flow seen
    // and flipped to bidirectional when the reverse direction also shows up.
    const tcpRoutes = new Map<string, MapRoute>();
    for (const conn of connections) {
        const from = resolve(conn.source_pod, conn.source_ip);
        const to = resolve(conn.dest_pod, conn.dest_ip);
        if (from === to) continue;
        if (from.startsWith('ext:') && to.startsWith('ext:')) continue;
        const forwardKey = `${from}>${to}`;
        const reverseKey = `${to}>${from}`;
        const existing = tcpRoutes.get(forwardKey) ?? tcpRoutes.get(reverseKey);
        if (!existing) {
            tcpRoutes.set(forwardKey, {
                id: `tcp:${forwardKey}`,
                kind: 'tcp',
                from,
                to,
                ports: [conn.dest_port],
                flows: 1,
                events: conn.event_count ?? 0,
                srttUs: conn.last_srtt_us ?? 0,
                minRttUs: conn.last_min_rtt_us ?? 0,
                established: !!conn.is_established,
                bidirectional: false,
                states: conn.state ? [conn.state] : [],
            });
            continue;
        }
        if (!existing.ports.includes(conn.dest_port)) existing.ports.push(conn.dest_port);
        existing.flows += 1;
        existing.events += conn.event_count ?? 0;
        existing.srttUs = Math.max(existing.srttUs, conn.last_srtt_us ?? 0);
        existing.minRttUs = existing.minRttUs ? Math.min(existing.minRttUs, conn.last_min_rtt_us || existing.minRttUs) : (conn.last_min_rtt_us ?? 0);
        existing.established = existing.established || !!conn.is_established;
        if (conn.state && !existing.states.includes(conn.state)) existing.states.push(conn.state);
        if (existing.from === to) existing.bidirectional = true;
    }
    for (const route of tcpRoutes.values()) {
        route.ports.sort((a, b) => a - b);
        routes.push(route);
    }

    for (const entry of redirects) {
        const from = resolve('', entry.service_ip);
        const to = resolve('', entry.target_ip);
        if (from === to) continue;
        routes.push({
            id: `redirect:${from}:${entry.service_port}>${to}:${entry.target_port}`,
            kind: 'redirect',
            from,
            to,
            ports: [entry.service_port, entry.target_port],
            flows: 0,
            events: 0,
            srttUs: 0,
            minRttUs: 0,
            established: true,
            bidirectional: false,
            states: [],
        });
    }

    const namespaces = [...new Set([...pods.values()].map((p) => p.namespace).concat([...svcMap.values()].map((s) => s.namespace)))].sort();

    return { nodes, pods, services: svcMap, externals, routes, namespaces };
}

export function entityOf(graph: ClusterGraph, id: string): MapEntity | undefined {
    return graph.pods.get(id) ?? graph.services.get(id) ?? graph.externals.get(id) ?? graph.nodes.find((n) => n.id === id);
}

export function entityLabel(graph: ClusterGraph, id: string): string {
    const entity = entityOf(graph, id);
    if (!entity) return id;
    switch (entity.kind) {
        case 'pod':
            return entity.name;
        case 'service':
            return `${entity.name} (svc)`;
        case 'external':
            return entity.label;
        case 'node':
            return entity.name;
    }
}

export function entityNamespace(entity: MapEntity | undefined): string | null {
    if (!entity) return null;
    return entity.kind === 'pod' || entity.kind === 'service' ? entity.namespace : null;
}

/** Entities and routes one hop away from a focus entity, for hover/selection highlighting. */
export function neighborhood(graph: ClusterGraph, focusId: string | null, focusRouteId: string | null) {
    const entities = new Set<string>();
    const routes = new Set<string>();
    if (focusRouteId) {
        const route = graph.routes.find((r) => r.id === focusRouteId);
        if (route) {
            routes.add(route.id);
            entities.add(route.from);
            entities.add(route.to);
        }
    }
    if (focusId) {
        entities.add(focusId);
        const node = graph.nodes.find((n) => n.id === focusId);
        if (node) {
            node.podIds.forEach((p) => entities.add(p));
        }
        for (const route of graph.routes) {
            const touches = route.from === focusId || route.to === focusId || (node && (node.podIds.includes(route.from) || node.podIds.includes(route.to)));
            if (!touches) continue;
            routes.add(route.id);
            entities.add(route.from);
            entities.add(route.to);
        }
        const svc = graph.services.get(focusId);
        svc?.backendIds.forEach((p) => entities.add(p));
    }
    return { entities, routes };
}

export const formatMs = (us: number) => (us >= 1000 ? `${(us / 1000).toFixed(us >= 10000 ? 0 : 1)} ms` : `${Math.round(us)} µs`);

export function latencyTone(srttUs: number): Tone {
    if (srttUs <= 0) return 'idle';
    if (srttUs > 10000) return 'crit';
    if (srttUs > 5000) return 'warn';
    return 'ok';
}

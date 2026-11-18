import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    FiAlertCircle, FiCheckCircle, FiGitMerge, FiMaximize2, FiPause, FiPlay, FiSearch, FiTag, FiX, FiZap,
} from 'react-icons/fi';
import { useClusterTopology } from '../hooks/useClusterTopology';
import { useRouteSources } from '../hooks/useRouteSources';
import { useClusterHealth } from '../hooks/useClusterHealth';
import { useClusterMetrics } from '../hooks/useMetrics';
import { usePodRestart, podKey } from '../hooks/usePodRestart';
import { api } from '../services/api';
import { timeAgo, useNow } from '../utils/time';
import { ClusterMap } from './topology/ClusterMap';
import { RoutesPanel } from './topology/RoutesPanel';
import { DetailsPanel } from './topology/DetailsPanel';
import { RecommendationsPanel } from './topology/RecommendationsPanel';
import { layoutGraph } from './topology/layout';
import {
    buildGraph, entityLabel, entityNamespace, entityOf,
    type ClusterGraph, type PodEntity, type RouteKind,
} from './topology/model';
import { computeRecommendations, loadThresholds, saveThresholds, type ThresholdConfig } from './topology/recommendations';
import './NetworkTopology.css';

const NS_PALETTE = ['#818cf8', '#22d3ee', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb923c', '#a3e635'];

type Layers = Record<RouteKind, boolean>;

interface Filters {
    node: string;
    namespace: string;
    layers: Layers;
}

/** Narrows the graph to one node and/or namespace while keeping every route that still has both ends visible. */
function filterGraph(full: ClusterGraph, { node, namespace, layers }: Filters): ClusterGraph {
    const nsOk = (ns: string | null) => namespace === 'all' || ns === namespace;
    const pods = new Map<string, PodEntity>();
    const nodes = full.nodes
        .filter((n) => node === 'all' || n.id === node)
        .map((n) => {
            const podIds = n.podIds.filter((pid) => {
                const pod = full.pods.get(pid);
                if (!pod || !nsOk(pod.namespace)) return false;
                pods.set(pid, pod);
                return true;
            });
            return { ...n, podIds };
        });

    const podOrOther = (id: string) => (full.pods.has(id) ? pods.has(id) : true);
    let routes = full.routes.filter((r) => layers[r.kind] && podOrOther(r.from) && podOrOther(r.to));

    const referenced = new Set(routes.flatMap((r) => [r.from, r.to]));
    const services = new Map(
        [...full.services.values()]
            .filter((s) => nsOk(s.namespace))
            .map((s) => ({ ...s, backendIds: s.backendIds.filter((p) => pods.has(p)) }))
            .filter((s) => s.backendIds.length > 0 || referenced.has(s.id))
            .map((s) => [s.id, s] as const),
    );
    routes = routes.filter((r) => (full.services.has(r.from) ? services.has(r.from) : true) && (full.services.has(r.to) ? services.has(r.to) : true));
    const stillReferenced = new Set(routes.flatMap((r) => [r.from, r.to]));
    const externals = new Map([...full.externals.values()].filter((e) => stillReferenced.has(e.id)).map((e) => [e.id, e] as const));

    return { nodes, pods, services, externals, routes, namespaces: full.namespaces };
}

export function NetworkTopology() {
    const topo = useClusterTopology();
    const sources = useRouteSources();
    const health = useClusterHealth();
    const metricsByNode = useClusterMetrics();
    const { restart, restarting, notice, dismissNotice } = usePodRestart();
    const now = useNow(5000);

    const [layers, setLayers] = useState<Layers>({ service: true, tcp: true, redirect: true });
    const [nodeFilter, setNodeFilter] = useState('all');
    const [nsFilter, setNsFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [hoverId, setHoverId] = useState<string | null>(null);
    const [hoverRouteId, setHoverRouteId] = useState<string | null>(null);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
    const [showLabels, setShowLabels] = useState(false);
    const [paused, setPaused] = useState(false);
    const [showRecs, setShowRecs] = useState(false);
    const [thresholds, setThresholds] = useState<ThresholdConfig>(loadThresholds);
    const [fitSignal, setFitSignal] = useState(0);
    const [logs, setLogs] = useState<{ pod: string; text: string; loading: boolean } | null>(null);
    const [confirmRestart, setConfirmRestart] = useState<PodEntity | null>(null);

    const fullGraph = useMemo(
        () => buildGraph({
            topology: topo.topology,
            services: sources.services,
            connections: sources.connections,
            redirects: sources.redirects,
            health: health.data,
            metricsByNode,
        }),
        [topo.topology, sources.services, sources.connections, sources.redirects, health.data, metricsByNode],
    );

    const graph = useMemo(
        () => filterGraph(fullGraph, { node: nodeFilter, namespace: nsFilter, layers }),
        [fullGraph, nodeFilter, nsFilter, layers],
    );
    const layout = useMemo(() => layoutGraph(graph), [graph]);

    const nsColor = useCallback(
        (ns: string) => NS_PALETTE[Math.max(0, fullGraph.namespaces.indexOf(ns)) % NS_PALETTE.length],
        [fullGraph.namespaces],
    );

    const recommendations = useMemo(() => computeRecommendations(fullGraph.pods.values(), thresholds), [fullGraph.pods, thresholds]);
    const flags = useMemo(() => new Map(recommendations.map((r) => [r.podId, r.severity] as const)), [recommendations]);

    const highlightIds = useMemo(() => {
        const q = search.trim().toLowerCase();
        const out = new Set<string>();
        if (!q) return out;
        for (const pod of graph.pods.values()) {
            if ([pod.name, pod.namespace, pod.ip, pod.app, pod.node].some((v) => v?.toLowerCase().includes(q))) out.add(pod.id);
        }
        for (const svc of graph.services.values()) {
            if ([svc.name, svc.namespace, svc.clusterIp].some((v) => v?.toLowerCase().includes(q))) out.add(svc.id);
        }
        for (const ext of graph.externals.values()) {
            if (ext.label.toLowerCase().includes(q) || ext.ip.includes(q)) out.add(ext.id);
        }
        return out;
    }, [search, graph]);

    // Selection can outlive the entity (pod restarted, filter changed); drop it quietly.
    useEffect(() => {
        if (selectedId && !entityOf(graph, selectedId)) setSelectedId(null);
        if (selectedRouteId && !graph.routes.some((r) => r.id === selectedRouteId)) setSelectedRouteId(null);
    }, [graph, selectedId, selectedRouteId]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (logs) setLogs(null);
            else if (confirmRestart) setConfirmRestart(null);
            else { setSelectedId(null); setSelectedRouteId(null); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [logs, confirmRestart]);

    const routesForPanel = useMemo(() => {
        if (selectedId) {
            const node = graph.nodes.find((n) => n.id === selectedId);
            const members = new Set(node ? node.podIds : [selectedId]);
            return graph.routes.filter((r) => members.has(r.from) || members.has(r.to));
        }
        return graph.routes;
    }, [graph, selectedId]);

    const counts = useMemo(() => {
        const c: Record<RouteKind, number> = { service: 0, tcp: 0, redirect: 0 };
        for (const r of fullGraph.routes) c[r.kind] += 1;
        return c;
    }, [fullGraph.routes]);

    const selectEntity = (id: string | null) => {
        setSelectedRouteId(null);
        setSelectedId(id);
    };

    const locate = (podId: string) => {
        if (!graph.pods.has(podId)) {
            setNodeFilter('all');
            setNsFilter('all');
        }
        setShowRecs(false);
        selectEntity(podId);
        setFitSignal((s) => s + 1);
    };

    const viewLogs = async (pod: PodEntity) => {
        setLogs({ pod: pod.name, text: '', loading: true });
        try {
            const result = await api.getPodLogs(pod.namespace, pod.name, 200);
            setLogs({ pod: pod.name, text: result.success ? result.logs || 'No log output.' : `Error: ${result.error ?? 'unknown'}`, loading: false });
        } catch (err) {
            setLogs({ pod: pod.name, text: `Error fetching logs: ${err instanceof Error ? err.message : String(err)}`, loading: false });
        }
    };

    const toggleLayer = (kind: RouteKind) => setLayers((prev) => ({ ...prev, [kind]: !prev[kind] }));

    const focusLabel = selectedId ? entityLabel(fullGraph, selectedId) : null;
    const selectedNs = entityNamespace(selectedId ? entityOf(fullGraph, selectedId) : undefined);
    const totalPods = fullGraph.pods.size;
    const tcpAge = sources.connectionsUpdatedAt ? timeAgo(new Date(sources.connectionsUpdatedAt).toISOString(), now) : null;

    return (
        <div className="tp-page">
            <header className="tp-header">
                <div className="tp-title">
                    <h1><FiGitMerge /> Cluster route map</h1>
                    <p>Where pods run, which services front them, and the live TCP paths between them.</p>
                </div>
                <div className="tp-stats">
                    <div className="tp-stat"><strong>{fullGraph.nodes.length}</strong><span>nodes</span></div>
                    <div className="tp-stat"><strong>{nodeFilter === 'all' && nsFilter === 'all' ? totalPods : `${graph.pods.size}/${totalPods}`}</strong><span>pods</span></div>
                    <div className="tp-stat"><strong>{fullGraph.services.size}</strong><span>services</span></div>
                    <div className="tp-stat"><strong>{graph.routes.length}</strong><span>routes shown</span></div>
                    <div className={`tp-live${sources.connectionsError ? ' is-off' : tcpAge ? ' is-on' : ''}`}>
                        <span className="tp-dot" />
                        {sources.connectionsError ? 'TCP flows unavailable' : tcpAge ? `TCP flows ${tcpAge}` : 'waiting for TCP flows'}
                    </div>
                </div>
            </header>

            <div className="tp-toolbar">
                <label className="tp-control">
                    <span>Node</span>
                    <select className="tp-select" value={nodeFilter} onChange={(e) => setNodeFilter(e.target.value)}>
                        <option value="all">All nodes</option>
                        {fullGraph.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}{n.ip ? ` (${n.ip})` : ''}</option>)}
                    </select>
                </label>
                <label className="tp-control">
                    <span>Namespace</span>
                    <select className="tp-select" value={nsFilter} onChange={(e) => setNsFilter(e.target.value)}>
                        <option value="all">All namespaces</option>
                        {fullGraph.namespaces.map((ns) => <option key={ns} value={ns}>{ns}</option>)}
                    </select>
                </label>
                <label className="tp-control tp-search">
                    <FiSearch />
                    <input
                        type="search"
                        placeholder="Find pod, service, IP…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        aria-label="Search the map"
                    />
                    {search && <button type="button" className="tp-icon-btn" onClick={() => setSearch('')} aria-label="Clear search"><FiX /></button>}
                </label>

                <div className="tp-layers" role="group" aria-label="Route layers">
                    <button type="button" className={`tp-chip kind-service${layers.service ? ' is-on' : ''}`} onClick={() => toggleLayer('service')} aria-pressed={layers.service}>
                        <i /> Service → pod <b>{counts.service}</b>
                    </button>
                    <button type="button" className={`tp-chip kind-tcp${layers.tcp ? ' is-on' : ''}`} onClick={() => toggleLayer('tcp')} aria-pressed={layers.tcp}>
                        <i /> Live TCP <b>{counts.tcp}</b>
                    </button>
                    <button type="button" className={`tp-chip kind-redirect${layers.redirect ? ' is-on' : ''}`} onClick={() => toggleLayer('redirect')} aria-pressed={layers.redirect} title={sources.redirectsAvailable ? 'eBPF DNAT redirects installed by the routing component' : 'DNAT map not loaded on the connected daemon'}>
                        <i /> Redirects <b>{counts.redirect}</b>
                    </button>
                </div>

                <div className="tp-toolbar-right">
                    <button type="button" className={`tp-btn${showLabels ? ' is-active' : ''}`} onClick={() => setShowLabels((v) => !v)} aria-pressed={showLabels} title="Show latency on every TCP route">
                        <FiTag /> Labels
                    </button>
                    <button type="button" className="tp-btn" onClick={() => setPaused((v) => !v)} aria-pressed={paused} title={paused ? 'Resume flow animation' : 'Pause flow animation'}>
                        {paused ? <FiPlay /> : <FiPause />} {paused ? 'Resume' : 'Pause'}
                    </button>
                    <button type="button" className="tp-btn" onClick={() => setFitSignal((s) => s + 1)} title="Fit the whole map in view">
                        <FiMaximize2 /> Fit
                    </button>
                    <button type="button" className={`tp-btn${showRecs ? ' is-active' : ''}`} onClick={() => setShowRecs((v) => !v)} aria-pressed={showRecs}>
                        <FiZap /> Recommendations
                        {recommendations.length > 0 && <span className="tp-pill">{recommendations.length}</span>}
                    </button>
                </div>
            </div>

            {(sources.servicesError || topo.error) && (
                <div className="tp-banner is-warn" role="status">
                    {topo.error && <span>Topology: {topo.error}. </span>}
                    {sources.servicesError && <span>Services: {sources.servicesError}. </span>}
                    Showing the last data received.
                </div>
            )}

            <div className="tp-body">
                <div className="tp-map-wrap">
                    {!topo.loaded ? (
                        <div className="tp-placeholder">
                            <div className="tp-spinner" />
                            <strong>Connecting to the daemon…</strong>
                            <span>Waiting for the first cluster snapshot.</span>
                        </div>
                    ) : fullGraph.nodes.length === 0 ? (
                        <div className="tp-placeholder">
                            <strong>No nodes reported</strong>
                            <span>The daemon has no Kubernetes client, or the cluster is empty.</span>
                        </div>
                    ) : (
                        <ClusterMap
                            graph={graph}
                            layout={layout}
                            nsColor={nsColor}
                            hoverId={hoverId}
                            selectedId={selectedId}
                            hoverRouteId={hoverRouteId}
                            selectedRouteId={selectedRouteId}
                            highlightIds={highlightIds}
                            flags={flags}
                            showLabels={showLabels}
                            paused={paused}
                            fitSignal={fitSignal}
                            onHover={setHoverId}
                            onHoverRoute={setHoverRouteId}
                            onSelect={selectEntity}
                            onSelectRoute={(id) => { setSelectedId(null); setSelectedRouteId(id); }}
                        />
                    )}

                    <div className="tp-legend" aria-hidden="true">
                        <span className="tp-legend-group">
                            <i className="tp-legend-dot tone-ok" /> healthy
                            <i className="tp-legend-dot tone-warn" /> degraded
                            <i className="tp-legend-dot tone-crit" /> failing
                        </span>
                        <span className="tp-legend-group">
                            <i className="tp-legend-line kind-service" /> service selector
                            <i className="tp-legend-line kind-tcp" /> TCP flow (colour = RTT)
                            <i className="tp-legend-line kind-redirect" /> eBPF redirect
                        </span>
                        {fullGraph.namespaces.length > 0 && (
                            <span className="tp-legend-group">
                                {fullGraph.namespaces.slice(0, 8).map((ns) => (
                                    <span key={ns} className="tp-legend-ns"><i style={{ background: nsColor(ns) }} />{ns}</span>
                                ))}
                            </span>
                        )}
                        <span className="tp-legend-note">
                            TCP flows are the ones seen by the daemon this page talks to{sources.reportingNode ? ` (${sources.reportingNode})` : ''}.
                        </span>
                    </div>
                </div>

                <div className="tp-side">
                    {selectedId && (
                        <DetailsPanel
                            graph={fullGraph}
                            entityId={selectedId}
                            onClose={() => setSelectedId(null)}
                            onSelect={selectEntity}
                            onViewLogs={viewLogs}
                            onRestart={setConfirmRestart}
                            restarting={(() => {
                                const pod = fullGraph.pods.get(selectedId);
                                return pod ? restarting.has(podKey(pod.namespace, pod.name)) : false;
                            })()}
                        />
                    )}
                    <RoutesPanel
                        graph={fullGraph}
                        routes={routesForPanel}
                        focusLabel={focusLabel ? `${focusLabel}${selectedNs ? ` · ${selectedNs}` : ''}` : null}
                        onClearFocus={() => setSelectedId(null)}
                        selectedRouteId={selectedRouteId}
                        onSelectRoute={(id) => { setSelectedId(null); setSelectedRouteId(id); }}
                        onHoverRoute={setHoverRouteId}
                        onSelectEntity={selectEntity}
                    />
                </div>
            </div>

            {showRecs && (
                <RecommendationsPanel
                    suggestions={recommendations}
                    thresholds={thresholds}
                    onSaveThresholds={(next) => { setThresholds(next); saveThresholds(next); }}
                    onLocate={locate}
                    onClose={() => setShowRecs(false)}
                />
            )}

            {notice && (
                <div className={`tp-toast ${notice.ok ? 'is-ok' : 'is-err'}`} role="status">
                    {notice.ok ? <FiCheckCircle /> : <FiAlertCircle />}
                    <span>{notice.message}</span>
                    <button type="button" className="tp-icon-btn" onClick={dismissNotice} aria-label="Dismiss"><FiX /></button>
                </div>
            )}

            {confirmRestart && (
                <div className="tp-modal-backdrop" onClick={() => setConfirmRestart(null)}>
                    <div className="tp-modal tp-modal-sm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
                        <h3>Restart {confirmRestart.name}?</h3>
                        <p>Kubernetes deletes the pod and its controller recreates it. Any in-flight requests to it are dropped.</p>
                        <div className="tp-modal-actions">
                            <button type="button" className="tp-btn" onClick={() => setConfirmRestart(null)}>Cancel</button>
                            <button
                                type="button"
                                className="tp-btn is-warning"
                                onClick={() => {
                                    restart({ namespace: confirmRestart.namespace, name: confirmRestart.name, node: confirmRestart.node });
                                    setConfirmRestart(null);
                                }}
                            >
                                Restart pod
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {logs && (
                <div className="tp-modal-backdrop" onClick={() => setLogs(null)}>
                    <div className="tp-modal tp-modal-logs" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
                        <header>
                            <h3>Logs · {logs.pod}</h3>
                            <button type="button" className="tp-icon-btn" onClick={() => setLogs(null)} aria-label="Close logs"><FiX /></button>
                        </header>
                        <pre>{logs.loading ? 'Loading…' : logs.text}</pre>
                    </div>
                </div>
            )}
        </div>
    );
}

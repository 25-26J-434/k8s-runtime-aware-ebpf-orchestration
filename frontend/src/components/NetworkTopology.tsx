import { useState, useEffect, useRef, useMemo } from 'react';
import { useMetrics } from '../hooks/useMetrics';
import { api, API_BASE } from '../services/api';
import { topologyWebSocket } from '../services/websocket';
import { getPodRaw, getPodRecent, num, useTelemetryVersion } from '../lib/telemetry';
import { podHealth } from '../lib/recentPodMetrics';
import { PodLabeler } from '../lib/podLabel';
import { fmtInt, fmtNs } from '../lib/format';
import { drawTopology, stepTopology, type Zone } from './topologyCanvas';
import { 
    FiRefreshCw, FiTrash2, FiX, FiCheckCircle, 
    FiAlertCircle, FiTerminal, FiRotateCw, FiZap,
    FiServer, FiGlobe
} from 'react-icons/fi';
import './NetworkTopology.css';

export const NODE_ZONE_COLORS = [
    { fill: 'rgba(255,255,255,0.018)', stroke: 'rgba(106,165,255,0.45)', label: 'rgba(160,197,255,0.95)' },
    { fill: 'rgba(255,255,255,0.018)', stroke: 'rgba(178,140,240,0.45)', label: 'rgba(205,180,250,0.95)' },
    { fill: 'rgba(255,255,255,0.018)', stroke: 'rgba(208,122,45,0.50)',  label: 'rgba(240,175,115,0.95)' },
    { fill: 'rgba(255,255,255,0.018)', stroke: 'rgba(217,82,122,0.45)',  label: 'rgba(245,155,180,0.95)' },
    { fill: 'rgba(255,255,255,0.018)', stroke: 'rgba(168,138,28,0.50)',  label: 'rgba(220,195,100,0.95)' },
];

const NS_PALETTE = [
    { fill: 'rgba(74,138,232,0.06)',  stroke: 'rgba(74,138,232,0.30)',  label: 'rgba(150,187,245,0.95)' },
    { fill: 'rgba(155,114,224,0.06)', stroke: 'rgba(155,114,224,0.30)', label: 'rgba(200,172,245,0.95)' },
    { fill: 'rgba(208,122,45,0.06)',  stroke: 'rgba(208,122,45,0.30)',  label: 'rgba(238,172,112,0.95)' },
    { fill: 'rgba(217,82,122,0.06)',  stroke: 'rgba(217,82,122,0.30)',  label: 'rgba(243,150,178,0.95)' },
    { fill: 'rgba(168,138,28,0.06)',  stroke: 'rgba(168,138,28,0.30)',  label: 'rgba(218,192,98,0.95)' },
];

export interface PodNode {
    id: string;
    name: string;
    /** Short name drawn on the map. */
    label?: string;
    namespace: string;
    node?: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    health: 'good' | 'warning' | 'critical';
    connections: number;
    isDragging?: boolean;
    /** Layout anchor the pod is pulled towards. */
    ax?: number;
    ay?: number;
    zone?: number;
    metrics: {
        dns_latency?: number;
        tcp_retransmissions?: number;
        packet_loss?: number;
        events?: number;
    };
}

export interface Connection {
    source: string;
    target: string;
    latency: number;
    packets: number;
}

interface MigrationSuggestion {
    pod: string;
    namespace: string;
    reason: string;
    severity: 'high' | 'medium' | 'low';
    action: string;
    aiSuggestion: string;
    metrics: {
        tcp_issues: number;
        dns_latency: number;
        packet_loss: number;
        cpu_latency: number;
    };
    logs?: string;
}

export function NetworkTopology() {
    // Find node key from selected node name using useMetrics to get availableNodes
    // We need to call useMetrics to get availableNodes, but we'll use a separate call for metrics
    const { availableNodes } = useMetrics(3000, null);
    
    // Get selected node key from localStorage (sync with Dashboard)
    const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(() => {
        const saved = localStorage.getItem('selectedNodeKey');
        return saved || null;
    });
    
    // Auto-select first node when nodes become available (if none selected)
    useEffect(() => {
        if (availableNodes.length > 0 && !selectedNodeKey) {
            setSelectedNodeKey(availableNodes[0].key);
        }
    }, [availableNodes, selectedNodeKey]);
    
    // Find selected node name from key
    const selectedNode = selectedNodeKey 
        ? availableNodes.find(node => node.key === selectedNodeKey)?.name || null
        : null;
    
    // Get metrics for selected node (or first node if none selected)
    const { metrics: displayMetrics } = useMetrics(3000, selectedNodeKey);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasDimsRef = useRef({ w: 1200, h: 700 });
    const [canvasDims, setCanvasDims] = useState({ w: 1200, h: 700 });
    const [pods, setPods] = useState<PodNode[]>([]);
    const [connections, setConnections] = useState<Connection[]>([]);
    const [realConnections, setRealConnections] = useState<any[]>([]);
    const podsRef = useRef<PodNode[]>([]);
    const zonesRef = useRef<Zone[]>([]);
    const layoutKeyRef = useRef('');
    const labelerRef = useRef(new PodLabeler());
    const dragIdRef = useRef<string | null>(null);
    const sceneRef = useRef<any>(null);
    const [hiddenNs, setHiddenNs] = useState<Set<string>>(new Set());
    const [hover, setHover] = useState<{ pod: PodNode; x: number; y: number } | null>(null);
    const [selectedPod, setSelectedPod] = useState<PodNode | null>(null);
    const [draggedPod, setDraggedPod] = useState<PodNode | null>(null);
    const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
    const [isPaused, setIsPaused] = useState(false);
    const [showNsLinks, setShowNsLinks] = useState(false);
    const [showMigrationAdvisor, setShowMigrationAdvisor] = useState(false);
    const [showThresholdPanel, setShowThresholdPanel] = useState(false);
    const [viewMode, setViewMode] = useState<'node' | 'cluster'>('cluster');
    const [migrationSuggestions, setMigrationSuggestions] = useState<MigrationSuggestion[]>([]);
    const [podLogs, setPodLogs] = useState<{pod: string, logs: string} | null>(null);
    const [actionResult, setActionResult] = useState<{type: 'success' | 'error', message: string} | null>(null);
    const [selectedPodMetrics, setSelectedPodMetrics] = useState<any>(null);
    const [loadingLogs, setLoadingLogs] = useState<{[key: string]: boolean}>({});
    const [clusterTopology, setClusterTopology] = useState<any>(null);

    // Resize canvas to fill its container responsively
    useEffect(() => {
        const frame = containerRef.current;
        const canvas = canvasRef.current;
        if (!frame || !canvas) return;

        const observer = new ResizeObserver(entries => {
            for (const entry of entries) {
                const { width, height } = entry.contentRect;
                const w = Math.max(400, Math.floor(width));
                const h = Math.max(300, Math.floor(height));
                const dpr = window.devicePixelRatio || 1;
                canvas.width = Math.round(w * dpr);
                canvas.height = Math.round(h * dpr);
                canvasDimsRef.current = { w, h };
                setCanvasDims({ w, h });
            }
        });
        observer.observe(frame);
        return () => observer.disconnect();
    }, []);

    // Threshold configuration state
    interface ThresholdConfig {
        dns_latency_critical: number;
        dns_latency_high: number;
        dns_latency_medium: number;
        tcp_retrans_critical: number;
        tcp_retrans_high: number;
        tcp_retrans_medium: number;
        packet_loss_critical: number;
        packet_loss_high: number;
        packet_loss_medium: number;
        cpu_latency_critical: number;
        cpu_latency_high: number;
    }
    
    const [thresholds, setThresholds] = useState<ThresholdConfig>(() => {
        const saved = localStorage.getItem('migrationThresholds');
        return saved ? JSON.parse(saved) : {
            dns_latency_critical: 10000,
            dns_latency_high: 5000,
            dns_latency_medium: 2000,
            tcp_retrans_critical: 10,
            tcp_retrans_high: 3,
            tcp_retrans_medium: 1,
            packet_loss_critical: 5,
            packet_loss_high: 2,
            packet_loss_medium: 0,
            cpu_latency_critical: 20000,
            cpu_latency_high: 10000,
        };
    });
    
    const [editThresholds, setEditThresholds] = useState<ThresholdConfig>(thresholds);

    // Namespace → colour mapping (stable across renders)
    const namespaceColorMap = useMemo(() => {
        const nsSet = [...new Set(pods.map(p => p.namespace))].sort();
        const map: Record<string, typeof NS_PALETTE[0]> = {};
        nsSet.forEach((ns, i) => { map[ns] = NS_PALETTE[i % NS_PALETTE.length]; });
        return map;
    }, [pods]);
    
    // Fetch cluster topology via websocket (includes all nodes)
    useEffect(() => {
        let mounted = true;

        const handleTopologyUpdate = (topologyData: any) => {
            if (mounted && topologyData) {
                setClusterTopology(topologyData);
            }
        };

        // Connect to topology websocket
        topologyWebSocket.connect();
        topologyWebSocket.subscribe('topology', handleTopologyUpdate);

        // Fallback to REST API if websocket fails
        const fetchTopologyFallback = async () => {
            if (!topologyWebSocket.isConnected() && mounted) {
                try {
                    const topology = await api.getClusterTopology();
                    if (mounted) {
                        setClusterTopology(topology);
                    }
                } catch (err) {
                    console.error('[Topology] Failed to fetch topology:', err);
                }
            }
        };

        // Initial fallback after delay
        setTimeout(fetchTopologyFallback, 2000);

        return () => {
            mounted = false;
            topologyWebSocket.unsubscribe('topology', handleTopologyUpdate);
        };
    }, []);

    // The daemon serves observed TCP connections over REST only, so poll it.
    useEffect(() => {
        let mounted = true;
        const load = async () => {
            try {
                const res = await api.getConnectionTopology('established');
                if (mounted && Array.isArray(res?.connections)) setRealConnections(res.connections);
            } catch {
                /* connection tracking is optional */
            }
        };
        void load();
        const id = setInterval(load, 8000);
        return () => { mounted = false; clearInterval(id); };
    }, []);

    const telemetryVersion = useTelemetryVersion();

    // Build pods, node zones and connections for the current view
    useEffect(() => {
        const allNodes: any[] = clusterTopology?.nodes ?? [];
        let source: any[] = allNodes;
        if (viewMode === 'node') {
            const match = allNodes.find((n: any) => n.name === selectedNode);
            source = match ? [match] : displayMetrics?.pods
                ? [{ name: selectedNode, pods: Object.keys(displayMetrics.pods).map((k) => ({ namespace: k.split('/')[0], name: k.split('/')[1] })) }]
                : [];
        }
        if (!source.length) return;

        const { w, h } = canvasDims;
        const cols = Math.max(1, Math.min(source.length, Math.round(Math.sqrt((source.length * w) / (h * 0.75)))));
        const rows = Math.ceil(source.length / cols);
        const cellW = w / cols;
        const cellH = h / rows;
        const prev = new Map(podsRef.current.map((p) => [p.id, p]));
        const keepPositions = layoutKeyRef.current === `${viewMode}:${source.map((n) => n.name).join()}:${w}x${h}`;
        layoutKeyRef.current = `${viewMode}:${source.map((n) => n.name).join()}:${w}x${h}`;

        const next: PodNode[] = [];
        const zones: Zone[] = source.map((node: any, i: number) => {
            const row = Math.floor(i / cols);
            const inRow = row === rows - 1 ? source.length - row * cols : cols;
            const offset = (w - inRow * cellW) / 2;
            const zone: Zone = {
                name: node.name, ip: node.ip, color: allNodes.findIndex((n: any) => n.name === node.name),
                cx: offset + cellW * (i - row * cols) + cellW / 2,
                cy: cellH * row + cellH / 2 + 4,
                rx: cellW / 2 - 18, ry: cellH / 2 - 20,
            };
            // Namespaces sit around the zone so each forms its own group.
            const byNs = new Map<string, any[]>();
            (node.pods || []).forEach((p: any) => {
                const ns = p.namespace || 'default';
                byNs.set(ns, [...(byNs.get(ns) ?? []), p]);
            });
            const groups = [...byNs.entries()].sort((x, y) => y[1].length - x[1].length);
            groups.forEach(([ns, list], g) => {
                const angle = (g / groups.length) * Math.PI * 2 - Math.PI * 0.75;
                const spread = groups.length > 1 ? 0.5 : 0;
                const ax = zone.cx + Math.cos(angle) * zone.rx * spread;
                const ay = zone.cy + Math.sin(angle) * zone.ry * spread;
                list.forEach((pod: any, k: number) => {
                    const id = `${ns}/${pod.name}`;
                    const raw = getPodRaw(id);
                    const recent = getPodRecent(node.name, id);
                    const health = podHealth(recent, thresholds.dns_latency_critical, thresholds.dns_latency_high);
                    const old = keepPositions ? prev.get(id) : undefined;
                    const r = 20 + 17 * Math.sqrt(k);
                    next.push({
                        id, name: pod.name, namespace: ns, node: node.name, zone: i, ax, ay,
                        x: old?.x ?? ax + Math.cos(k * 2.4) * r,
                        y: old?.y ?? ay + Math.sin(k * 2.4) * r,
                        vx: 0, vy: 0, health, connections: 0,
                        metrics: {
                            dns_latency: recent.dnsLatencyUs, tcp_retransmissions: recent.retransmissions, packet_loss: recent.packetLoss,
                            events: (raw?.dns_latency?.total_events || 0) + (raw?.tcp_metrics?.total_events || 0),
                        },
                    });
                });
            });
            return zone;
        });

        // Number replicas across the whole cluster so labels match in every view
        const clusterPods = allNodes.flatMap((n: any) => (n.pods || []).map((p: any) => {
            const namespace = p.namespace || 'default';
            return { id: `${namespace}/${p.name}`, name: p.name as string, namespace };
        }));
        const labels = labelerRef.current.label(clusterPods.length ? clusterPods : next);
        next.forEach((p) => { p.label = labels.get(p.id); });

        const byId = new Map(next.map((p) => [p.id, p]));
        const links = new Map<string, Connection>();
        realConnections.forEach((c: any) => {
            if (!c.source_pod || !c.dest_pod || c.source_pod === c.dest_pod) return;
            const x = byId.get(c.source_pod);
            const y = byId.get(c.dest_pod);
            if (!x || !y) return;
            const key = [c.source_pod, c.dest_pod].sort().join('->');
            const link = links.get(key);
            if (link) {
                link.packets += c.event_count || 0;
                link.latency = Math.max(link.latency, num(c.last_srtt_us) ?? 0);
            } else {
                links.set(key, { source: c.source_pod, target: c.dest_pod, latency: num(c.last_srtt_us) ?? 0, packets: c.event_count || 0 });
                x.connections++;
                y.connections++;
            }
        });

        zonesRef.current = zones;
        podsRef.current = next;
        setPods(next);
        setConnections([...links.values()]);
        setSelectedPod((cur) => (cur ? byId.get(cur.id) ?? null : null));
    }, [viewMode, clusterTopology, canvasDims, selectedNode, displayMetrics, realConnections, thresholds, telemetryVersion]);

    // Analyze metrics for pod recommendations
    useEffect(() => {
        if (!displayMetrics?.pods) {
            return;
        }

        const suggestions: MigrationSuggestion[] = [];
        
        Object.entries(displayMetrics.pods).forEach(([podKey, podData]: [string, any]) => {
            const [namespace, name] = podKey.split('/');
            const dnsMetrics = podData.dns_latency;
            const tcpMetrics = podData.tcp_metrics;
            const schedMetrics = podData.sched_latency;
            
            let issues: string[] = [];
            let severity: 'high' | 'medium' | 'low' = 'low';
            let aiSuggestion = '';
            let action = '';

            const dnsLatency = (num(dnsMetrics?.avg_latency_ns) ?? 0) / 1000;
            const tcpRetrans = tcpMetrics?.retransmissions || 0;
            const packetLoss = tcpMetrics?.packet_loss || 0;
            const cpuLatency = schedMetrics?.avg_runqueue_latency_us || 0;

            // AI-powered analysis using user-defined thresholds
            if (dnsLatency > thresholds.dns_latency_critical) {
                issues.push('Critical DNS latency');
                severity = 'high';
                action = 'Restart Pod';
                aiSuggestion = 'DNS resolver is severely degraded. Recommend immediate pod restart to re-establish DNS connections.';
            } else if (dnsLatency > thresholds.dns_latency_high) {
                issues.push('High DNS latency');
                severity = 'high';
                action = 'Investigate DNS';
                aiSuggestion = 'DNS queries are slow. Check DNS server health or consider using a local DNS cache.';
            } else if (dnsLatency > thresholds.dns_latency_medium) {
                issues.push('Elevated DNS latency');
                severity = 'medium';
                action = 'Monitor DNS';
                aiSuggestion = 'DNS latency is higher than optimal. Monitor DNS performance and consider optimization.';
            }

            if (tcpRetrans > thresholds.tcp_retrans_critical) {
                issues.push('Excessive TCP retransmissions');
                severity = 'high';
                action = 'Migrate Pod';
                aiSuggestion = 'Network path is unreliable. Recommend migrating pod to a different node with better network connectivity.';
            } else if (tcpRetrans > thresholds.tcp_retrans_high) {
                issues.push('TCP retransmissions detected');
                severity = severity === 'high' ? 'high' : 'medium';
                action = 'Monitor Network';
                aiSuggestion = 'TCP retransmissions indicate network congestion. Monitor node network metrics and consider QoS policies.';
            } else if (tcpRetrans > thresholds.tcp_retrans_medium) {
                issues.push('Minor TCP retransmissions');
                severity = severity === 'high' ? 'high' : severity === 'medium' ? 'medium' : 'low';
                action = 'Monitor';
                aiSuggestion = 'Some TCP retransmissions detected. This is normal but worth monitoring if it increases.';
            }

            if (packetLoss > thresholds.packet_loss_critical) {
                issues.push('Critical packet loss');
                severity = 'high';
                action = 'Urgent: Migrate Pod';
                aiSuggestion = 'Severe packet loss detected. Network interface may be failing. Immediate pod migration recommended.';
            } else if (packetLoss > thresholds.packet_loss_high) {
                issues.push('Packet loss detected');
                severity = 'high';
                action = 'Check Network';
                aiSuggestion = 'Packet loss is affecting performance. Verify network interface health and check for network saturation.';
            } else if (packetLoss > thresholds.packet_loss_medium) {
                issues.push('Minor packet loss');
                severity = severity === 'high' ? 'high' : 'medium';
                action = 'Monitor Network';
                aiSuggestion = 'Packet loss detected. Monitor network health to ensure it doesn\'t worsen.';
            }

            if (cpuLatency > thresholds.cpu_latency_critical) {
                issues.push('High CPU scheduling latency');
                severity = severity === 'high' ? 'high' : 'medium';
                action = 'Reduce CPU Load';
                aiSuggestion = 'Pod is experiencing CPU starvation. Consider increasing CPU limits or moving to a less loaded node.';
            } else if (cpuLatency > thresholds.cpu_latency_high) {
                issues.push('Moderate CPU scheduling latency');
                severity = severity === 'high' ? 'high' : 'medium';
                action = 'Monitor CPU';
                aiSuggestion = 'CPU scheduling latency is elevated. Monitor CPU usage and consider adjusting resource limits.';
            }

            if (issues.length > 0) {
                suggestions.push({
                    pod: name,
                    namespace,
                    reason: issues.join(', '),
                    severity,
                    action: action || 'Monitor',
                    aiSuggestion: aiSuggestion || 'No immediate action required. Continue monitoring pod metrics.',
                    metrics: {
                        tcp_issues: tcpRetrans + packetLoss,
                        dns_latency: dnsLatency,
                        packet_loss: packetLoss,
                        cpu_latency: cpuLatency
                    }
                });
            }
        });

        setMigrationSuggestions(suggestions.sort((a, b) => {
            const severityOrder = { high: 3, medium: 2, low: 1 };
            return severityOrder[b.severity] - severityOrder[a.severity];
        }));

    }, [displayMetrics, thresholds]);

    // One render loop for the component's lifetime; it reads the latest state from refs.
    useEffect(() => {
        sceneRef.current = { connections, selectedId: selectedPod?.id ?? null, isPaused, nsColors: namespaceColorMap, hiddenNs, showNsLinks, hoverId: hover?.pod.id ?? null };
    }, [connections, selectedPod, isPaused, namespaceColorMap, hiddenNs, showNsLinks, hover]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        let raf = 0;
        const frame = () => {
            const scene = sceneRef.current;
            if (scene) {
                if (!scene.isPaused) stepTopology(podsRef.current, zonesRef.current, dragIdRef.current);
                drawTopology(ctx, podsRef.current, zonesRef.current, { ...scene, isPaused: scene.isPaused || !!still, dragId: dragIdRef.current });
            }
            raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(raf);
    }, []);

    // Mouse handlers
    const pointer = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const podAt = (x: number, y: number) =>
        podsRef.current.find((p) => !hiddenNs.has(p.namespace) && Math.hypot(p.x - x, p.y - y) < 24);

    const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const { x, y } = pointer(e);
        const pod = podAt(x, y);
        if (pod) {
            dragIdRef.current = pod.id;
            setDraggedPod(pod);
            setDragOffset({ x: x - pod.x, y: y - pod.y });
            setHover(null);
        }
        setSelectedPod(pod ?? null);
        if (pod) setShowMigrationAdvisor(false);
        setSelectedPodMetrics(pod ? getPodRaw(pod.id) : null);
    };

    const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const { x, y } = pointer(e);
        if (dragIdRef.current) {
            const pod = podsRef.current.find((p) => p.id === dragIdRef.current);
            if (pod) {
                pod.x = x - dragOffset.x;
                pod.y = y - dragOffset.y;
                pod.vx = 0;
                pod.vy = 0;
            }
            return;
        }
        const pod = podAt(x, y);
        setHover(pod ? { pod, x, y } : null);
    };

    const handleMouseUp = () => {
        dragIdRef.current = null;
        setDraggedPod(null);
    };

    // Pod actions
    const handleDeletePod = async () => {
        if (!selectedPod) return;
        if (!window.confirm(`Delete pod ${selectedPod.name}?`)) return;
        
        try {
            const response = await fetch(`${API_BASE}/api/pod/action`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'delete',
                    namespace: selectedPod.namespace,
                    pod_name: selectedPod.name,
                })
            });
            
            const result = await response.json();
            if (result.success) {
                setActionResult({ type: 'success', message: `Pod deleted successfully` });
                setSelectedPod(null);
            } else {
                setActionResult({ type: 'error', message: result.error || 'Failed to delete pod' });
            }
        } catch (error) {
            setActionResult({ type: 'error', message: `Error: ${error}` });
        }
        
        setTimeout(() => setActionResult(null), 5000);
    };

    const handleRestartPod = async () => {
        if (!selectedPod) return;
        if (!window.confirm(`Restart pod ${selectedPod.name}?`)) return;
        
        try {
            const response = await fetch(`${API_BASE}/api/pod/action`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'restart',
                    namespace: selectedPod.namespace,
                    pod_name: selectedPod.name,
                })
            });
            
            const result = await response.json();
            if (result.success) {
                setActionResult({ type: 'success', message: `Pod restart initiated` });
            } else {
                setActionResult({ type: 'error', message: result.error || 'Failed to restart pod' });
            }
        } catch (error) {
            setActionResult({ type: 'error', message: `Error: ${error}` });
        }
        
        setTimeout(() => setActionResult(null), 5000);
    };

    const handleViewLogs = async () => {
        if (!selectedPod) return;
        
        try {
            const response = await fetch(`${API_BASE}/api/pod/logs?namespace=${selectedPod.namespace}&pod=${selectedPod.name}&lines=100`);
            const result = await response.json();
            if (result.success) {
                setPodLogs({ pod: selectedPod.name, logs: result.logs || 'No logs available' });
            } else {
                setPodLogs({ pod: selectedPod.name, logs: `Error: ${result.error}` });
            }
        } catch (error) {
            setPodLogs({ pod: selectedPod.name, logs: `Error fetching logs: ${error}` });
        }
    };

    // Note: fetchLogsForPod removed - automatic log fetching for migration suggestions was disabled
    // Logs can still be fetched manually when viewing suggestion details
    
    // Get pod count for selected node from cluster topology
    const selectedNodePodCount = selectedNode && clusterTopology?.nodes
        ? (() => {
            const selectedNodeData = clusterTopology.nodes.find((node: any) => node.name === selectedNode);
            return selectedNodeData?.pods?.length || 0;
          })()
        : pods.length;

    return (
        <div className="network-topology-pro">
            {/* Header */}
            <div className="topology-header-pro">
                <div>
                    <h2 className="page-title">Pod Network Topology</h2>
                    <span className="topology-stats">
                        {viewMode === 'cluster'
                            ? `${clusterTopology?.nodes?.length ?? 0} nodes · ${pods.length} pods · ${connections.length} live connections`
                            : (selectedNode ? `${selectedNodePodCount} Pods on ${selectedNode}` : `${pods.length} Pods`)
                        }
                    </span>
                </div>
                <div className="topology-controls-pro">
                    {/* Unified view selector: Cluster View + per-node options */}
                    <div className="topology-view-select-wrap">
                        {viewMode === 'cluster' ? <FiGlobe className="topology-view-select-icon" /> : <FiServer className="topology-view-select-icon" />}
                        <select
                            className="topology-view-select"
                            value={viewMode === 'cluster' ? '__cluster__' : (selectedNodeKey || '')}
                            onChange={(e) => {
                                const val = e.target.value;
                                if (val === '__cluster__') {
                                    setViewMode('cluster');
                                } else {
                                    setViewMode('node');
                                    setSelectedNodeKey(val || null);
                                    if (val) localStorage.setItem('selectedNodeKey', val);
                                }
                            }}
                        >
                            <option value="__cluster__">Cluster View — All Nodes</option>
                            {availableNodes.length > 0 && (
                                <optgroup label="Single Node">
                                    {availableNodes.map((node) => (
                                        <option key={node.key} value={node.key}>
                                            {node.name}{node.ip ? ` (${node.ip})` : ''}
                                        </option>
                                    ))}
                                </optgroup>
                            )}
                        </select>
                    </div>

                    <button 
                        className={`control-btn-pro ${isPaused ? '' : 'active'}`}
                        onClick={() => setIsPaused(!isPaused)}
                    >
                        {isPaused ? <FiRefreshCw /> : ''}
                        {isPaused ? 'Resume' : 'Pause'}
                    </button>
                    <button
                        className={`control-btn-pro ${showNsLinks ? 'active' : ''}`}
                        onClick={() => setShowNsLinks(!showNsLinks)}
                    >
                        Namespace Links
                    </button>
                    <button 
                        className={`control-btn-pro ${showMigrationAdvisor ? 'active' : ''}`}
                        onClick={() => { setShowMigrationAdvisor(!showMigrationAdvisor); setSelectedPod(null); }}
                    >
                        <FiZap />
                        Pod Recommendations
                        {migrationSuggestions.length > 0 && (
                            <span className="badge">{migrationSuggestions.length}</span>
                        )}
                    </button>
                </div>
            </div>

            {/* Action notification */}
            {actionResult && (
                <div className={`action-notification ${actionResult.type}`}>
                    {actionResult.type === 'success' ? <FiCheckCircle /> : <FiAlertCircle />}
                    <span>{actionResult.message}</span>
                    <button onClick={() => setActionResult(null)}><FiX /></button>
                </div>
            )}

            {/* Namespace bar */}
            {Object.keys(namespaceColorMap).length > 0 && (
                <div className="topology-ns-bar">
                    <span className="topology-ns-bar-label">Namespaces</span>
                    {Object.entries(namespaceColorMap).map(([ns, colors]) => (
                        <button
                            type="button"
                            key={ns}
                            className={`topology-ns-tag ${hiddenNs.has(ns) ? 'off' : ''}`}
                            aria-pressed={!hiddenNs.has(ns)}
                            title={hiddenNs.has(ns) ? `Show ${ns}` : `Hide ${ns}`}
                            onClick={() => setHiddenNs((cur) => { const n = new Set(cur); if (n.has(ns)) n.delete(ns); else n.add(ns); return n; })}
                            style={{
                                color: colors.label,
                                borderColor: colors.stroke,
                                background: colors.fill,
                            }}
                        >
                            <span className="topology-ns-tag-dot" style={{ background: colors.stroke }} />
                            {ns}
                        </button>
                    ))}
                </div>
            )}

            {/* Canvas */}
            <div className="topology-canvas-container">
                <div className="topology-canvas-frame" ref={containerRef}>
                    <canvas
                        ref={canvasRef}
                        onMouseDown={handleMouseDown}
                        onMouseMove={handleMouseMove}
                        onMouseUp={handleMouseUp}
                        onMouseLeave={() => { handleMouseUp(); setHover(null); }}
                        style={{ cursor: draggedPod ? 'grabbing' : hover ? 'pointer' : 'default', display: 'block', width: '100%', height: '100%' }}
                    />

                    {hover && (
                        <div className="ke-topo-tip" style={{ left: Math.min(hover.x + 16, canvasDims.w - 250), top: Math.min(hover.y + 16, canvasDims.h - 150) }}>
                            <b>{hover.pod.name}</b>
                            <dl className="ke-kv">
                                <div><dt>Namespace</dt><dd>{hover.pod.namespace}</dd></div>
                                <div><dt>Node</dt><dd>{hover.pod.node}</dd></div>
                                <div><dt>DNS recent</dt><dd>{hover.pod.metrics.dns_latency ? fmtNs(hover.pod.metrics.dns_latency * 1000) : '—'}</dd></div>
                                <div><dt>Retransmissions / loss (15 s)</dt><dd>{fmtInt(hover.pod.metrics.tcp_retransmissions)} / {fmtInt(hover.pod.metrics.packet_loss)}</dd></div>
                                <div><dt>Connected pods</dt><dd>{hover.pod.connections}</dd></div>
                            </dl>
                        </div>
                    )}
                    <div className="ke-topo-legend">
                        <span><i style={{ background: '#4a8ae8' }} />Healthy</span>
                        <span><i style={{ background: '#d9a036' }} />Warning</span>
                        <span><i style={{ background: '#e5565f' }} />Critical</span>
                        <span><i className="line" style={{ background: '#dfe7f3' }} />Observed TCP connection</span>
                        {showNsLinks && <span><i className="line" style={{ background: '#5a5a5a' }} />Same namespace</span>}
                    </div>
                    {pods.length === 0 && (
                        <div className="topology-empty">
                            <p>No pods available</p>
                            <span>Deploy pods to see network topology</span>
                        </div>
                    )}
                </div>
            </div>


            {/* Selected pod panel with full eBPF metrics */}
            {selectedPod && (
                <div className="selected-pod-panel-expanded">
                    <div className="panel-header">
                        <div>
                            <h3>{selectedPod.name}</h3>
                            <span className="panel-namespace">{selectedPod.namespace}</span>
                        </div>
                        <button onClick={() => setSelectedPod(null)}><FiX /></button>
                    </div>
                    
                    <div className="panel-metrics-expanded">
                        <div className="metrics-section">
                            <h4>Health Status</h4>
                            <div className="panel-metric">
                                <span>Overall Health:</span>
                                <span className={`health-badge ${selectedPod.health}`}>
                                    {selectedPod.health.toUpperCase()}
                                </span>
                            </div>
                            <div className="panel-metric">
                                <span>Connections:</span>
                                <span>{selectedPod.connections}</span>
                            </div>
                        </div>

                        {selectedPodMetrics?.dns_latency && (
                            <div className="metrics-section">
                                <h4>DNS Metrics</h4>
                                <div className="panel-metric">
                                    <span>Recent Latency:</span>
                                    <span>{selectedPod.metrics.dns_latency ? fmtNs(selectedPod.metrics.dns_latency * 1000) : '—'}</span>
                                </div>
                                <div className="panel-metric">
                                    <span>Avg Latency:</span>
                                    <span>{fmtNs(num(selectedPodMetrics.dns_latency?.avg_latency_ns))}</span>
                                </div>
                                <div className="panel-metric">
                                    <span>Max Latency:</span>
                                    <span>{fmtNs(num(selectedPodMetrics.dns_latency?.max_latency_ns))}</span>
                                </div>
                                <div className="panel-metric">
                                    <span>Total Queries:</span>
                                    <span>{selectedPodMetrics.dns_latency?.total_events || 0}</span>
                                </div>
                            </div>
                        )}

                        {selectedPodMetrics?.tcp_metrics && (
                            <div className="metrics-section">
                                <h4>TCP Metrics</h4>
                                <div className="panel-metric">
                                    <span>Avg SRTT:</span>
                                    <span>{((selectedPodMetrics.tcp_metrics?.avg_srtt_us || 0) / 1000).toFixed(2)} ms</span>
                                </div>
                                <div className="panel-metric">
                                    <span>Retransmissions:</span>
                                    <span className={(selectedPodMetrics.tcp_metrics?.retransmissions || 0) > 5 ? 'metric-warning' : ''}>
                                        {selectedPodMetrics.tcp_metrics?.retransmissions || 0}
                                    </span>
                                </div>
                                <div className="panel-metric">
                                    <span>Packet Loss:</span>
                                    <span className={(selectedPodMetrics.tcp_metrics?.packet_loss || 0) > 3 ? 'metric-critical' : ''}>
                                        {selectedPodMetrics.tcp_metrics?.packet_loss || 0}
                                    </span>
                                </div>
                                <div className="panel-metric">
                                    <span>Bad Handshakes:</span>
                                    <span>{selectedPodMetrics.tcp_metrics?.bad_handshakes || 0}</span>
                                </div>
                                <div className="panel-metric">
                                    <span>Total Events:</span>
                                    <span>{selectedPodMetrics.tcp_metrics?.total_events || 0}</span>
                                </div>
                            </div>
                        )}

                        {selectedPodMetrics?.sched_latency && (
                            <div className="metrics-section">
                                <h4>CPU Scheduling</h4>
                                <div className="panel-metric">
                                    <span>Avg Run Queue:</span>
                                    <span>{((selectedPodMetrics.sched_latency?.avg_runqueue_latency_us || 0) / 1000).toFixed(2)} ms</span>
                                </div>
                                <div className="panel-metric">
                                    <span>Max Latency:</span>
                                    <span>{((selectedPodMetrics.sched_latency?.max_runqueue_latency_us || 0) / 1000).toFixed(2)} ms</span>
                                </div>
                                <div className="panel-metric">
                                    <span>CPU Starvation:</span>
                                    <span className={(selectedPodMetrics.sched_latency?.cpu_starvation_count || 0) > 10 ? 'metric-warning' : ''}>
                                        {selectedPodMetrics.sched_latency?.cpu_starvation_count || 0}
                                    </span>
                                </div>
                                <div className="panel-metric">
                                    <span>Total Events:</span>
                                    <span>{selectedPodMetrics.sched_latency?.total_events || 0}</span>
                                </div>
                            </div>
                        )}

                        {!selectedPodMetrics && (
                            <div className="metrics-section">
                                <p className="no-metrics">No eBPF metrics available yet. Pod may be starting up.</p>
                            </div>
                        )}
                    </div>

                    <div className="panel-actions">
                        <button className="action-btn primary" onClick={handleViewLogs}>
                            <FiTerminal />
                            View Logs
                        </button>
                        <button className="action-btn warning" onClick={handleRestartPod}>
                            <FiRotateCw />
                            Restart Pod
                        </button>
                        <button className="action-btn danger" onClick={handleDeletePod}>
                            <FiTrash2 />
                            Delete Pod
                        </button>
                    </div>
                </div>
            )}

            {/* Pod logs modal */}
            {podLogs && (
                <div className="logs-modal">
                    <div className="logs-container">
                        <div className="logs-header">
                            <h3>Pod Logs: {podLogs.pod}</h3>
                            <button onClick={() => setPodLogs(null)}><FiX /></button>
                        </div>
                        <pre className="logs-content">{podLogs.logs}</pre>
                    </div>
                </div>
            )}

            {/* Pod Recommendations Panel */}
            {showMigrationAdvisor && (
                <div className="migration-advisor-panel">
                    <div className="advisor-header">
                        <div>
                            <h3>Pod Recommendations</h3>
                            <span className="advisor-subtitle">Real-time eBPF-based recommendations</span>
                        </div>
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <button 
                                onClick={() => setShowThresholdPanel(!showThresholdPanel)}
                                style={{
                                    padding: '0.5rem 1rem',
                                    background: showThresholdPanel ? 'rgba(74, 138, 232, 0.2)' : 'rgba(88, 88, 88, 0.3)',
                                    border: '1px solid rgba(88, 88, 88, 0.5)',
                                    borderRadius: '6px',
                                    color: '#e9e9e9',
                                    cursor: 'pointer',
                                    fontSize: '0.875rem'
                                }}
                            >
                                Configure Thresholds
                            </button>
                            <button onClick={() => setShowMigrationAdvisor(false)}><FiX /></button>
                        </div>
                    </div>
                    
                    {/* Threshold Configuration Panel */}
                    {showThresholdPanel && (
                        <div style={{
                            padding: '1.5rem',
                            background: 'rgba(21, 21, 21, 0.8)',
                            borderBottom: '1px solid rgba(88, 88, 88, 0.3)',
                            borderTop: '1px solid rgba(88, 88, 88, 0.3)'
                        }}>
                            <h4 style={{ margin: '0 0 1rem 0', color: '#e9e9e9', fontSize: '1rem' }}>Metric Thresholds</h4>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '1rem', marginBottom: '1rem' }}>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        DNS Latency - Critical (μs)
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.dns_latency_critical}
                                        onChange={(e) => setEditThresholds({...editThresholds, dns_latency_critical: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        DNS Latency - High (μs)
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.dns_latency_high}
                                        onChange={(e) => setEditThresholds({...editThresholds, dns_latency_high: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        DNS Latency - Medium (μs)
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.dns_latency_medium}
                                        onChange={(e) => setEditThresholds({...editThresholds, dns_latency_medium: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        TCP Retransmissions - Critical
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.tcp_retrans_critical}
                                        onChange={(e) => setEditThresholds({...editThresholds, tcp_retrans_critical: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        TCP Retransmissions - High
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.tcp_retrans_high}
                                        onChange={(e) => setEditThresholds({...editThresholds, tcp_retrans_high: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        Packet Loss - Critical
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.packet_loss_critical}
                                        onChange={(e) => setEditThresholds({...editThresholds, packet_loss_critical: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        Packet Loss - High
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.packet_loss_high}
                                        onChange={(e) => setEditThresholds({...editThresholds, packet_loss_high: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        CPU Latency - Critical (μs)
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.cpu_latency_critical}
                                        onChange={(e) => setEditThresholds({...editThresholds, cpu_latency_critical: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', marginBottom: '0.5rem', color: '#a6a6a6', fontSize: '0.875rem' }}>
                                        CPU Latency - High (μs)
                                    </label>
                                    <input
                                        type="number"
                                        value={editThresholds.cpu_latency_high}
                                        onChange={(e) => setEditThresholds({...editThresholds, cpu_latency_high: Number(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '0.5rem',
                                            background: 'rgba(32, 32, 32, 0.8)',
                                            border: '1px solid rgba(88, 88, 88, 0.5)',
                                            borderRadius: '6px',
                                            color: '#e9e9e9'
                                        }}
                                    />
                                </div>
                            </div>
                            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                                <button
                                    onClick={() => {
                                        setThresholds(editThresholds);
                                        localStorage.setItem('migrationThresholds', JSON.stringify(editThresholds));
                                        setShowThresholdPanel(false);
                                    }}
                                    style={{
                                        padding: '0.5rem 1rem',
                                        background: 'rgba(74, 138, 232, 0.2)',
                                        border: '1px solid rgba(74, 138, 232, 0.4)',
                                        borderRadius: '6px',
                                        color: '#4a8ae8',
                                        cursor: 'pointer',
                                        fontSize: '0.875rem'
                                    }}
                                >
                                    Save
                                </button>
                                <button
                                    onClick={() => {
                                        setEditThresholds(thresholds);
                                        setShowThresholdPanel(false);
                                    }}
                                    style={{
                                        padding: '0.5rem 1rem',
                                        background: 'rgba(88, 88, 88, 0.3)',
                                        border: '1px solid rgba(88, 88, 88, 0.5)',
                                        borderRadius: '6px',
                                        color: '#a6a6a6',
                                        cursor: 'pointer',
                                        fontSize: '0.875rem'
                                    }}
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    )}
                    
                    <div className="advisor-content">
                        {migrationSuggestions.length === 0 ? (
                            <div className="advisor-empty">
                                <h4>All Pods Performing Optimally</h4>
                                <p>No migration recommendations at this time</p>
                            </div>
                        ) : (
                            <div className="suggestions-list">
                                {migrationSuggestions.map((suggestion, idx) => (
                                    <div key={idx} className={`suggestion-card ${suggestion.severity}`}>
                                        <div className="suggestion-header">
                                            <div>
                                                <h4>{suggestion.pod}</h4>
                                                <span className="suggestion-namespace">{suggestion.namespace}</span>
                                            </div>
                                            <span className={`severity-badge ${suggestion.severity}`}>
                                                {suggestion.severity.toUpperCase()}
                                            </span>
                                        </div>
                                        
                                        <div className="suggestion-reason">
                                            <span>{suggestion.reason}</span>
                                        </div>
                                        
                                        <div className="suggestion-content">
                                            <div className="notification-section">
                                                <div className="notification-header">
                                                    <span className="notification-badge">Notification</span>
                                                </div>
                                                <p className="notification-text">{suggestion.aiSuggestion}</p>
                                            </div>
                                            <div className="suggestion-section">
                                                <div className="suggestion-header-label">
                                                    <span>Suggestion</span>
                                                </div>
                                                <p className="suggestion-text">{suggestion.action}</p>
                                            </div>
                                        </div>
                                        
                                        <div className="suggestion-metrics">
                                            <div className="metric">
                                                <span>TCP Issues: {suggestion.metrics.tcp_issues}</span>
                                            </div>
                                            <div className="metric">
                                                <span>DNS: {(suggestion.metrics.dns_latency / 1000).toFixed(1)}ms</span>
                                            </div>
                                            <div className="metric">
                                                <span>Packet Loss: {suggestion.metrics.packet_loss}</span>
                                            </div>
                                            {suggestion.metrics.cpu_latency > 0 && (
                                                <div className="metric">
                                                    <span>CPU: {(suggestion.metrics.cpu_latency / 1000).toFixed(1)}ms</span>
                                                </div>
                                            )}
                                        </div>
                                        
                                        <div className="suggestion-action">
                                            <span className="migration-hint">
                                                Recommended Action: {suggestion.action}
                                            </span>
                                        </div>

                                        {suggestion.logs && (
                                            <details className="suggestion-logs">
                                                <summary>Recent Pod Logs</summary>
                                                <pre className="logs-preview">{suggestion.logs}</pre>
                                            </details>
                                        )}

                                        {loadingLogs[`${suggestion.namespace}/${suggestion.pod}`] && (
                                            <div className="logs-loading">Loading logs...</div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Legend */}
            <div className="topology-legend">
                <div className="legend-item">
                    <div className="legend-circle good"></div>
                    <span>Healthy</span>
                </div>
                <div className="legend-item">
                    <div className="legend-circle warning"></div>
                    <span>Warning</span>
                </div>
                <div className="legend-item">
                    <div className="legend-circle critical"></div>
                    <span>Critical</span>
                </div>
                <div className="legend-separator"></div>
                <div className="legend-item">
                    <div className="legend-arrow blue"></div>
                    <span>Good (&lt;5s)</span>
                </div>
                <div className="legend-item">
                    <div className="legend-arrow orange"></div>
                    <span>Slow (5-10s)</span>
                </div>
                <div className="legend-item">
                    <div className="legend-arrow red"></div>
                    <span>Poor (&gt;10s)</span>
                </div>
                <div className="legend-separator"></div>
                {Object.entries(namespaceColorMap).map(([ns, colors]) => (
                    <div key={ns} className="legend-item">
                        <div className="legend-ns-dot" style={{ background: colors.stroke, border: `1px dashed ${colors.stroke}` }} />
                        <span style={{ color: colors.label }}>{ns}</span>
                    </div>
                ))}
                <div className="legend-item" style={{ opacity: 0.6 }}>
                    <div className="legend-ns-dashed" />
                    <span>Same-namespace link</span>
                </div>
            </div>
        </div>
    );
}

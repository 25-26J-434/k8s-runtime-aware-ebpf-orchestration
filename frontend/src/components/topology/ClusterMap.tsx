import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { FiMaximize2, FiMinus, FiPlus } from 'react-icons/fi';
import {
    entityLabel,
    entityOf,
    formatMs,
    latencyTone,
    neighborhood,
    type ClusterGraph,
    type MapRoute,
    type Tone,
} from './model';
import { edgePath, ZONE_HEADER, type Box, type GraphLayout } from './layout';

export interface ClusterMapProps {
    graph: ClusterGraph;
    layout: GraphLayout;
    nsColor: (namespace: string) => string;
    hoverId: string | null;
    selectedId: string | null;
    hoverRouteId: string | null;
    selectedRouteId: string | null;
    /** Search hits: when non-empty everything else is dimmed. */
    highlightIds: Set<string>;
    /** Pods with an open recommendation, by severity. */
    flags: Map<string, 'high' | 'medium' | 'low'>;
    showLabels: boolean;
    paused: boolean;
    /** Bump to re-fit the view. */
    fitSignal: number;
    onHover: (id: string | null) => void;
    onHoverRoute: (id: string | null) => void;
    onSelect: (id: string | null) => void;
    onSelectRoute: (id: string | null) => void;
}

interface View {
    x: number;
    y: number;
    k: number;
}

const MIN_K = 0.15;
const MAX_K = 3;
const FIT_PAD = 48;

const ZONE_ACCENTS = ['#60a5fa', '#22d3ee', '#4ade80', '#c084fc', '#fb923c'];

const TONE_COLOR: Record<Tone, string> = {
    ok: '#22c55e',
    warn: '#f59e0b',
    crit: '#ef4444',
    idle: '#64748b',
};

const ROUTE_COLOR = {
    service: '#818cf8',
    redirect: '#fb923c',
    tcp: { ok: '#22d3ee', warn: '#fbbf24', crit: '#f87171', idle: '#94a3b8' } as Record<Tone, string>,
};

function routeColor(route: MapRoute): string {
    if (route.kind === 'service') return ROUTE_COLOR.service;
    if (route.kind === 'redirect') return ROUTE_COLOR.redirect;
    return ROUTE_COLOR.tcp[latencyTone(route.srttUs)];
}

function routeMarker(route: MapRoute): string {
    if (route.kind === 'service') return 'tp-arrow-service';
    if (route.kind === 'redirect') return 'tp-arrow-redirect';
    return `tp-arrow-tcp-${latencyTone(route.srttUs)}`;
}

function truncate(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function routeLabel(route: MapRoute): string {
    if (route.kind === 'service') return 'selector';
    if (route.kind === 'redirect') return `:${route.ports[0]} → :${route.ports[1]}`;
    const parts = [formatMs(route.srttUs)];
    if (route.ports.length) parts.push(`:${route.ports.slice(0, 3).join(',:')}`);
    if (route.flows > 1) parts.push(`×${route.flows}`);
    return parts.join('  ');
}

export function ClusterMap(props: ClusterMapProps) {
    const {
        graph, layout, nsColor, hoverId, selectedId, hoverRouteId, selectedRouteId, highlightIds, flags,
        showLabels, paused, fitSignal, onHover, onHoverRoute, onSelect, onSelectRoute,
    } = props;

    const containerRef = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ w: 0, h: 0 });
    const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
    const viewRef = useRef(view);
    viewRef.current = view;
    const userMovedRef = useRef(false);
    const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number; moved: boolean; pointerId: number } | null>(null);
    const suppressClickRef = useRef(false);
    const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const ro = new ResizeObserver((entries) => {
            const rect = entries[0]?.contentRect;
            if (rect) setSize({ w: Math.floor(rect.width), h: Math.floor(rect.height) });
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const fit = useCallback(() => {
        if (!size.w || !size.h || !layout.width || !layout.height) return;
        const k = Math.min((size.w - FIT_PAD) / layout.width, (size.h - FIT_PAD) / layout.height, 1.15);
        const safeK = Math.max(MIN_K, k);
        setView({
            x: (size.w - layout.width * safeK) / 2,
            y: Math.max(FIT_PAD / 2, (size.h - layout.height * safeK) / 2),
            k: safeK,
        });
    }, [size.w, size.h, layout.width, layout.height]);

    // Keep the whole cluster in view until the user takes over the camera.
    useEffect(() => {
        if (!userMovedRef.current) fit();
    }, [fit]);

    useEffect(() => {
        if (fitSignal === 0) return;
        userMovedRef.current = false;
        fit();
    }, [fitSignal, fit]);

    // React registers wheel listeners as passive, so native listener is needed to stop page scroll.
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const rect = el.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            const prev = viewRef.current;
            const factor = Math.exp(-e.deltaY * 0.0016);
            const k = Math.min(MAX_K, Math.max(MIN_K, prev.k * factor));
            const ratio = k / prev.k;
            userMovedRef.current = true;
            setView({ x: mx - (mx - prev.x) * ratio, y: my - (my - prev.y) * ratio, k });
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, []);

    const zoomBy = (factor: number) => {
        const prev = viewRef.current;
        const k = Math.min(MAX_K, Math.max(MIN_K, prev.k * factor));
        const ratio = k / prev.k;
        const cx = size.w / 2;
        const cy = size.h / 2;
        userMovedRef.current = true;
        setView({ x: cx - (cx - prev.x) * ratio, y: cy - (cy - prev.y) * ratio, k });
    };

    const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
        if (e.button !== 0) return;
        dragRef.current = { startX: e.clientX, startY: e.clientY, originX: view.x, originY: view.y, moved: false, pointerId: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) setTooltipPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        const drag = dragRef.current;
        if (!drag) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        suppressClickRef.current = true;
        userMovedRef.current = true;
        setView((v) => ({ ...v, x: drag.originX + dx, y: drag.originY + dy }));
    };

    const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
        const drag = dragRef.current;
        dragRef.current = null;
        if (drag && e.currentTarget.hasPointerCapture(drag.pointerId)) e.currentTarget.releasePointerCapture(drag.pointerId);
        if (drag?.moved) {
            // Let the click that follows this pointerup be ignored by entity handlers.
            window.setTimeout(() => { suppressClickRef.current = false; }, 0);
            return;
        }
        if (e.target === e.currentTarget || (e.target as Element).classList?.contains('tp-backdrop')) {
            onSelect(null);
            onSelectRoute(null);
        }
    };

    const clickEntity = (id: string) => (e: React.MouseEvent) => {
        e.stopPropagation();
        if (suppressClickRef.current) return;
        onSelectRoute(null);
        onSelect(selectedId === id ? null : id);
    };

    const clickRoute = (id: string) => (e: React.MouseEvent) => {
        e.stopPropagation();
        if (suppressClickRef.current) return;
        onSelect(null);
        onSelectRoute(selectedRouteId === id ? null : id);
    };

    const focus = useMemo(
        () => neighborhood(graph, hoverId ?? selectedId, hoverRouteId ?? selectedRouteId),
        [graph, hoverId, selectedId, hoverRouteId, selectedRouteId],
    );
    const hasFocus = focus.entities.size > 0;
    const hasSearch = highlightIds.size > 0;

    const entityDim = (id: string) => {
        if (hasFocus) return !focus.entities.has(id);
        if (hasSearch) return !highlightIds.has(id);
        return false;
    };
    const routeDim = (route: MapRoute) => {
        if (hasFocus) return !focus.routes.has(route.id);
        if (hasSearch) return !(highlightIds.has(route.from) || highlightIds.has(route.to));
        return false;
    };

    const edges = useMemo(() => {
        const out: Array<{ route: MapRoute; d: string; mid: { x: number; y: number } }> = [];
        for (const route of graph.routes) {
            const a = layout.boxes.get(route.from);
            const b = layout.boxes.get(route.to);
            if (!a || !b) continue;
            const geo = edgePath(a, b);
            out.push({ route, d: geo.d, mid: geo.mid });
        }
        // Draw structural routes first so live traffic sits on top.
        const order: Record<string, number> = { service: 0, redirect: 1, tcp: 2 };
        return out.sort((p, q) => order[p.route.kind] - order[q.route.kind]);
    }, [graph.routes, layout.boxes]);

    const tooltip = useMemo(() => {
        const routeId = hoverRouteId;
        if (routeId) {
            const route = graph.routes.find((r) => r.id === routeId);
            if (!route) return null;
            const lines: string[] = [];
            if (route.kind === 'service') lines.push('Service selector → backend pod');
            if (route.kind === 'redirect') lines.push(`eBPF redirect :${route.ports[0]} → :${route.ports[1]}`);
            if (route.kind === 'tcp') {
                lines.push(`${route.flows} flow${route.flows === 1 ? '' : 's'}${route.bidirectional ? ' · both directions' : ''}`);
                lines.push(`RTT ${formatMs(route.srttUs)}${route.minRttUs ? ` (min ${formatMs(route.minRttUs)})` : ''}`);
                if (route.ports.length) lines.push(`ports ${route.ports.join(', ')}`);
                if (route.states.length) lines.push(route.states.join(', '));
            }
            return { title: `${entityLabel(graph, route.from)} → ${entityLabel(graph, route.to)}`, lines, tone: route.kind === 'tcp' ? latencyTone(route.srttUs) : 'idle' as Tone };
        }
        if (!hoverId) return null;
        const entity = entityOf(graph, hoverId);
        if (!entity) return null;
        const degree = graph.routes.filter((r) => r.from === hoverId || r.to === hoverId).length;
        switch (entity.kind) {
            case 'pod':
                return {
                    title: entity.name,
                    lines: [
                        `${entity.namespace} · ${entity.node}`,
                        `${entity.statusLabel}${entity.restarts ? ` · ${entity.restarts} restarts` : ''}`,
                        entity.ip ? `IP ${entity.ip}` : 'no IP yet',
                        `${degree} route${degree === 1 ? '' : 's'}`,
                    ],
                    tone: entity.tone,
                };
            case 'service':
                return {
                    title: `${entity.name} (service)`,
                    lines: [`${entity.namespace} · ${entity.type}`, `ClusterIP ${entity.clusterIp}`, `${entity.backendIds.length} backend pod${entity.backendIds.length === 1 ? '' : 's'}`],
                    tone: entity.backendIds.length ? 'ok' : 'warn' as Tone,
                };
            case 'external':
                return { title: entity.label, lines: ['Outside the tracked pod set', `${degree} route${degree === 1 ? '' : 's'}`], tone: 'idle' as Tone };
            case 'node':
                return {
                    title: entity.name,
                    lines: [`${entity.role}${entity.ip ? ` · ${entity.ip}` : ''}`, `${entity.status}${entity.freshness ? ` · ${entity.freshness}` : ''}`, `${entity.podIds.length} pods`],
                    tone: entity.tone,
                };
        }
    }, [graph, hoverId, hoverRouteId]);

    const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const animate = !paused && !reduceMotion;

    const tooltipStyle = tooltipPos
        ? {
            left: Math.min(tooltipPos.x + 16, Math.max(0, size.w - 260)),
            top: Math.min(tooltipPos.y + 16, Math.max(0, size.h - 120)),
        }
        : undefined;

    return (
        <div className="tp-map" ref={containerRef}>
            <svg
                className={`tp-svg${dragRef.current?.moved ? ' is-panning' : ''}`}
                width={size.w}
                height={size.h}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onPointerLeave={() => { onHover(null); onHoverRoute(null); }}
                role="img"
                aria-label="Cluster route map"
            >
                <defs>
                    <pattern id="tp-grid" width="28" height="28" patternUnits="userSpaceOnUse">
                        <circle cx="1" cy="1" r="1" fill="rgba(148,163,184,0.13)" />
                    </pattern>
                    {(['ok', 'warn', 'crit', 'idle'] as Tone[]).map((tone) => (
                        <marker key={tone} id={`tp-arrow-tcp-${tone}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                            <path d="M 0 0 L 10 5 L 0 10 z" fill={ROUTE_COLOR.tcp[tone]} />
                        </marker>
                    ))}
                    <marker id="tp-arrow-service" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                        <path d="M 0 0 L 10 5 L 0 10 z" fill={ROUTE_COLOR.service} />
                    </marker>
                    <marker id="tp-arrow-redirect" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                        <path d="M 0 0 L 10 5 L 0 10 z" fill={ROUTE_COLOR.redirect} />
                    </marker>
                </defs>

                <rect className="tp-backdrop" width="100%" height="100%" fill="url(#tp-grid)" />

                <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
                    {/* Lane captions */}
                    {layout.hasServices && (
                        <text className="tp-lane-caption" x={0} y={-14}>SERVICES</text>
                    )}
                    {layout.hasExternals && (() => {
                        const first = [...graph.externals.keys()].map((id) => layout.boxes.get(id)).find(Boolean);
                        return first ? <text className="tp-lane-caption" x={0} y={first.y - 14}>EXTERNAL ENDPOINTS · outside the tracked pod set</text> : null;
                    })()}

                    {/* Node zones */}
                    {layout.zones.map((zone, i) => {
                        const node = graph.nodes.find((n) => n.id === zone.nodeId);
                        if (!node) return null;
                        const accent = ZONE_ACCENTS[i % ZONE_ACCENTS.length];
                        const dim = entityDim(node.id) && !node.podIds.some((p) => !entityDim(p));
                        const active = hoverId === node.id || selectedId === node.id;
                        return (
                            <g key={zone.nodeId} className={`tp-zone${dim ? ' is-dim' : ''}${active ? ' is-active' : ''}`} transform={`translate(${zone.x},${zone.y})`}>
                                <rect className="tp-zone-bg" width={zone.w} height={zone.h} rx={16} style={{ stroke: accent }} />
                                <g
                                    className="tp-zone-header"
                                    onClick={clickEntity(node.id)}
                                    onPointerEnter={() => onHover(node.id)}
                                    onPointerLeave={() => onHover(null)}
                                >
                                    <rect width={zone.w} height={ZONE_HEADER} rx={16} style={{ fill: accent, fillOpacity: 0.12 }} />
                                    <rect y={ZONE_HEADER - 10} width={zone.w} height={10} style={{ fill: accent, fillOpacity: 0.12 }} />
                                    <circle cx={20} cy={ZONE_HEADER / 2} r={5} fill={TONE_COLOR[node.tone]} />
                                    <text className="tp-zone-name" x={34} y={ZONE_HEADER / 2 + 1}>{truncate(node.name, 26)}</text>
                                    <text className="tp-zone-meta" x={zone.w - 14} y={ZONE_HEADER / 2 + 1} textAnchor="end">
                                        {node.role}{node.ip ? ` · ${node.ip}` : ''} · {node.podIds.length} pods
                                    </text>
                                </g>
                                {node.podIds.length === 0 && (
                                    <text className="tp-zone-empty" x={zone.w / 2} y={zone.h / 2 + ZONE_HEADER / 2} textAnchor="middle">no pods scheduled</text>
                                )}
                            </g>
                        );
                    })}

                    {/* Routes */}
                    <g className="tp-routes">
                        {edges.map(({ route, d }) => {
                            const color = routeColor(route);
                            const dim = routeDim(route);
                            const active = focus.routes.has(route.id) || selectedRouteId === route.id || hoverRouteId === route.id;
                            const width = route.kind === 'tcp' ? 2 + Math.min(3, Math.log2(route.flows + 1)) : route.kind === 'redirect' ? 2.4 : 1.6;
                            return (
                                <g key={route.id} className={`tp-route kind-${route.kind}${dim ? ' is-dim' : ''}${active ? ' is-active' : ''}`}>
                                    {/* wide invisible hit area */}
                                    <path
                                        d={d}
                                        className="tp-route-hit"
                                        onPointerEnter={() => onHoverRoute(route.id)}
                                        onPointerLeave={() => onHoverRoute(null)}
                                        onClick={clickRoute(route.id)}
                                    />
                                    <path
                                        d={d}
                                        className="tp-route-line"
                                        style={{ stroke: color, strokeWidth: active ? width + 1.2 : width }}
                                        strokeDasharray={route.kind === 'service' ? '7 6' : route.kind === 'redirect' ? '3 5' : undefined}
                                        markerEnd={`url(#${routeMarker(route)})`}
                                        markerStart={route.bidirectional ? `url(#${routeMarker(route)})` : undefined}
                                    />
                                    {animate && route.kind === 'tcp' && !dim && (
                                        <path d={d} className="tp-route-flow" style={{ stroke: color }} />
                                    )}
                                </g>
                            );
                        })}
                    </g>

                    {/* Pods */}
                    {[...graph.pods.values()].map((pod) => {
                        const box = layout.boxes.get(pod.id);
                        if (!box) return null;
                        const dim = entityDim(pod.id);
                        const selected = selectedId === pod.id;
                        const hovered = hoverId === pod.id;
                        const flag = flags.get(pod.id);
                        return (
                            <g
                                key={pod.id}
                                className={`tp-pod tone-${pod.tone}${dim ? ' is-dim' : ''}${selected ? ' is-selected' : ''}${hovered ? ' is-hover' : ''}${highlightIds.has(pod.id) ? ' is-match' : ''}`}
                                transform={`translate(${box.x},${box.y})`}
                                onPointerEnter={() => onHover(pod.id)}
                                onPointerLeave={() => onHover(null)}
                                onClick={clickEntity(pod.id)}
                            >
                                <rect className="tp-pod-bg" width={box.w} height={box.h} rx={10} />
                                <rect x={8} y={10} width={4} height={box.h - 20} rx={2} fill={nsColor(pod.namespace)} />
                                <text className="tp-pod-name" x={20} y={22}>{truncate(pod.name, 19)}</text>
                                <text className="tp-pod-meta" x={20} y={40}>{truncate(pod.namespace, 22)}</text>
                                <circle cx={box.w - 14} cy={14} r={4.5} fill={TONE_COLOR[pod.tone]} className={pod.tone === 'crit' ? 'tp-pulse' : undefined} />
                                {flag && (
                                    <g transform={`translate(${box.w - 14},${box.h - 14})`}>
                                        <circle r={7} className={`tp-flag sev-${flag}`} />
                                        <text y={3.5} textAnchor="middle" className="tp-flag-text">!</text>
                                    </g>
                                )}
                            </g>
                        );
                    })}

                    {/* Services */}
                    {[...graph.services.values()].map((svc) => {
                        const box = layout.boxes.get(svc.id);
                        if (!box) return null;
                        const dim = entityDim(svc.id);
                        return (
                            <g
                                key={svc.id}
                                className={`tp-svc${dim ? ' is-dim' : ''}${selectedId === svc.id ? ' is-selected' : ''}${hoverId === svc.id ? ' is-hover' : ''}${highlightIds.has(svc.id) ? ' is-match' : ''}${svc.backendIds.length ? '' : ' is-orphan'}`}
                                transform={`translate(${box.x},${box.y})`}
                                onPointerEnter={() => onHover(svc.id)}
                                onPointerLeave={() => onHover(null)}
                                onClick={clickEntity(svc.id)}
                            >
                                <rect className="tp-svc-bg" width={box.w} height={box.h} rx={box.h / 2} />
                                <polygon className="tp-svc-icon" transform={`translate(22,${box.h / 2})`} points="0,-8 7,-4 7,4 0,8 -7,4 -7,-4" fill={nsColor(svc.namespace)} />
                                <text className="tp-svc-name" x={36} y={box.h / 2 - 3}>{truncate(svc.name, 18)}</text>
                                <text className="tp-svc-meta" x={36} y={box.h / 2 + 11}>{truncate(svc.namespace, 16)} · {svc.backendIds.length} pod{svc.backendIds.length === 1 ? '' : 's'}</text>
                            </g>
                        );
                    })}

                    {/* External endpoints */}
                    {[...graph.externals.values()].map((ext) => {
                        const box = layout.boxes.get(ext.id);
                        if (!box) return null;
                        const dim = entityDim(ext.id);
                        return (
                            <g
                                key={ext.id}
                                className={`tp-ext${dim ? ' is-dim' : ''}${selectedId === ext.id ? ' is-selected' : ''}${hoverId === ext.id ? ' is-hover' : ''}`}
                                transform={`translate(${box.x},${box.y})`}
                                onPointerEnter={() => onHover(ext.id)}
                                onPointerLeave={() => onHover(null)}
                                onClick={clickEntity(ext.id)}
                            >
                                <rect className="tp-ext-bg" width={box.w} height={box.h} rx={8} />
                                <text className="tp-ext-name" x={box.w / 2} y={box.h / 2 + 4} textAnchor="middle">{truncate(ext.label, 20)}</text>
                            </g>
                        );
                    })}

                    {/* Route labels: always for focused routes, optionally for all TCP routes */}
                    {edges.map(({ route, mid }) => {
                        const active = focus.routes.has(route.id) || selectedRouteId === route.id || hoverRouteId === route.id;
                        const show = active || (showLabels && route.kind !== 'service' && !routeDim(route));
                        if (!show) return null;
                        const text = routeLabel(route);
                        const w = text.length * 6.4 + 14;
                        return (
                            <g key={`label-${route.id}`} className={`tp-route-label kind-${route.kind}`} transform={`translate(${mid.x},${mid.y})`}>
                                <rect x={-w / 2} y={-10} width={w} height={20} rx={10} style={{ stroke: routeColor(route) }} />
                                <text y={4} textAnchor="middle" style={{ fill: routeColor(route) }}>{text}</text>
                            </g>
                        );
                    })}
                </g>
            </svg>

            <div className="tp-map-controls">
                <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in"><FiPlus /></button>
                <button type="button" onClick={() => zoomBy(0.8)} aria-label="Zoom out" title="Zoom out"><FiMinus /></button>
                <button type="button" onClick={() => { userMovedRef.current = false; fit(); }} aria-label="Fit to view" title="Fit to view"><FiMaximize2 /></button>
                <span className="tp-map-zoom">{Math.round(view.k * 100)}%</span>
            </div>

            {tooltip && tooltipStyle && (
                <div className={`tp-tooltip tone-${tooltip.tone}`} style={tooltipStyle} role="tooltip">
                    <div className="tp-tooltip-title">{tooltip.title}</div>
                    {tooltip.lines.map((line, i) => (
                        <div key={i} className="tp-tooltip-line">{line}</div>
                    ))}
                </div>
            )}
        </div>
    );
}

export type { Box };

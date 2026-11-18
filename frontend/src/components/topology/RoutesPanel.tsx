import { useMemo, useState } from 'react';
import { FiArrowRight, FiRepeat, FiX } from 'react-icons/fi';
import { entityLabel, entityOf, formatMs, latencyTone, type ClusterGraph, type MapRoute, type RouteKind } from './model';

interface Props {
    graph: ClusterGraph;
    routes: MapRoute[];
    /** Name of the entity the list is scoped to, when one is selected. */
    focusLabel: string | null;
    onClearFocus: () => void;
    selectedRouteId: string | null;
    onSelectRoute: (id: string | null) => void;
    onHoverRoute: (id: string | null) => void;
    onSelectEntity: (id: string) => void;
}

type SortKey = 'latency' | 'flows' | 'name';

const KIND_LABEL: Record<RouteKind, string> = { service: 'Service', tcp: 'TCP', redirect: 'Redirect' };

function endpointClass(graph: ClusterGraph, id: string): string {
    const entity = entityOf(graph, id);
    return entity ? `kind-${entity.kind}` : '';
}

export function RoutesPanel({ graph, routes, focusLabel, onClearFocus, selectedRouteId, onSelectRoute, onHoverRoute, onSelectEntity }: Props) {
    const [sort, setSort] = useState<SortKey>('latency');

    const sorted = useMemo(() => {
        const order: Record<RouteKind, number> = { tcp: 0, redirect: 1, service: 2 };
        return [...routes].sort((a, b) => {
            if (sort === 'latency') return b.srttUs - a.srttUs || order[a.kind] - order[b.kind];
            if (sort === 'flows') return b.flows - a.flows || b.events - a.events;
            return entityLabel(graph, a.from).localeCompare(entityLabel(graph, b.from)) || entityLabel(graph, a.to).localeCompare(entityLabel(graph, b.to));
        });
    }, [routes, sort, graph]);

    return (
        <section className="tp-routes-panel" aria-label="Routes">
            <header className="tp-panel-header">
                <div>
                    <h3>Routes <span className="tp-count">{routes.length}</span></h3>
                    {focusLabel ? (
                        <p>
                            via <strong>{focusLabel}</strong>
                            <button type="button" className="tp-link" onClick={onClearFocus}><FiX /> clear</button>
                        </p>
                    ) : (
                        <p>Hover a row to trace it on the map.</p>
                    )}
                </div>
                <select className="tp-select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort routes">
                    <option value="latency">Slowest first</option>
                    <option value="flows">Busiest first</option>
                    <option value="name">By name</option>
                </select>
            </header>

            <div className="tp-routes-list">
                {sorted.length === 0 && (
                    <div className="tp-empty-note">
                        <strong>No routes to show</strong>
                        <span>Routes appear when services select pods, when TCP flows are observed, or when a redirect is installed.</span>
                    </div>
                )}
                {sorted.map((route) => {
                    const tone = route.kind === 'tcp' ? latencyTone(route.srttUs) : 'idle';
                    return (
                        <div
                            key={route.id}
                            className={`tp-route-row kind-${route.kind}${selectedRouteId === route.id ? ' is-selected' : ''}`}
                            onMouseEnter={() => onHoverRoute(route.id)}
                            onMouseLeave={() => onHoverRoute(null)}
                            onClick={() => onSelectRoute(selectedRouteId === route.id ? null : route.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectRoute(route.id); } }}
                        >
                            <span className={`tp-kind kind-${route.kind}`}>{KIND_LABEL[route.kind]}</span>
                            <div className="tp-route-endpoints">
                                <button type="button" className={`tp-endpoint ${endpointClass(graph, route.from)}`} onClick={(e) => { e.stopPropagation(); onSelectEntity(route.from); }}>
                                    {entityLabel(graph, route.from)}
                                </button>
                                {route.bidirectional ? <FiRepeat className="tp-route-dir" /> : <FiArrowRight className="tp-route-dir" />}
                                <button type="button" className={`tp-endpoint ${endpointClass(graph, route.to)}`} onClick={(e) => { e.stopPropagation(); onSelectEntity(route.to); }}>
                                    {entityLabel(graph, route.to)}
                                </button>
                            </div>
                            <div className="tp-route-stats">
                                {route.kind === 'tcp' && (
                                    <>
                                        <span className={`tp-latency tone-${tone}`}>{formatMs(route.srttUs)}</span>
                                        <span>{route.flows} flow{route.flows === 1 ? '' : 's'}</span>
                                        {route.ports.length > 0 && <span>:{route.ports.slice(0, 3).join(' :')}{route.ports.length > 3 ? ' …' : ''}</span>}
                                    </>
                                )}
                                {route.kind === 'redirect' && <span>:{route.ports[0]} → :{route.ports[1]}</span>}
                                {route.kind === 'service' && <span>selector match</span>}
                            </div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

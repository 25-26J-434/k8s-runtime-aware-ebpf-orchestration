import { FiRotateCw, FiTerminal, FiX } from 'react-icons/fi';
import { entityLabel, entityOf, formatMs, type ClusterGraph, type PodEntity } from './model';

interface Props {
    graph: ClusterGraph;
    entityId: string;
    onClose: () => void;
    onSelect: (id: string) => void;
    onViewLogs: (pod: PodEntity) => void;
    onRestart: (pod: PodEntity) => void;
    restarting: boolean;
}

function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'warn' | 'crit' }) {
    return (
        <div className="tp-row">
            <span>{label}</span>
            <strong className={tone ? `tone-${tone}` : undefined}>{value}</strong>
        </div>
    );
}

export function DetailsPanel({ graph, entityId, onClose, onSelect, onViewLogs, onRestart, restarting }: Props) {
    const entity = entityOf(graph, entityId);
    if (!entity) return null;

    const related = graph.routes.filter((r) => r.from === entityId || r.to === entityId);
    const inbound = related.filter((r) => r.to === entityId);
    const outbound = related.filter((r) => r.from === entityId);

    const header = (() => {
        switch (entity.kind) {
            case 'pod':
                return { title: entity.name, subtitle: `${entity.namespace} · on ${entity.node}`, tone: entity.tone, badge: entity.statusLabel };
            case 'service':
                return { title: entity.name, subtitle: `${entity.namespace} · ${entity.type}`, tone: entity.backendIds.length ? 'ok' : 'warn', badge: 'service' };
            case 'external':
                return { title: entity.label, subtitle: 'external endpoint', tone: 'idle', badge: 'external' };
            case 'node':
                return { title: entity.name, subtitle: `${entity.role}${entity.ip ? ` · ${entity.ip}` : ''}`, tone: entity.tone, badge: entity.status };
        }
    })();

    return (
        <aside className="tp-details" aria-label="Details">
            <header className="tp-panel-header">
                <div>
                    <h3>{header.title}</h3>
                    <p>{header.subtitle}</p>
                </div>
                <div className="tp-drawer-actions">
                    <span className={`tp-badge tone-${header.tone}`}>{header.badge}</span>
                    <button type="button" className="tp-icon-btn" onClick={onClose} aria-label="Close details"><FiX /></button>
                </div>
            </header>

            <div className="tp-details-body">
                {entity.kind === 'pod' && (
                    <>
                        <section className="tp-section">
                            <h4>Status</h4>
                            <Row label="Phase" value={entity.phase} />
                            {entity.ready !== undefined && <Row label="Ready" value={entity.ready ? 'yes' : 'no'} tone={entity.ready ? undefined : 'crit'} />}
                            {entity.restarts !== undefined && <Row label="Restarts" value={entity.restarts} tone={entity.restarts > 3 ? 'warn' : undefined} />}
                            <Row label="Pod IP" value={entity.ip || '—'} />
                            {entity.app && <Row label="App label" value={entity.app} />}
                            {entity.healthReasons && entity.healthReasons.length > 0 && (
                                <ul className="tp-reasons">
                                    {entity.healthReasons.map((r) => <li key={r}>{r}</li>)}
                                </ul>
                            )}
                        </section>

                        {entity.metrics ? (
                            <>
                                <section className="tp-section">
                                    <h4>DNS</h4>
                                    <Row label="Average latency" value={formatMs(entity.metrics.dnsAvgUs)} tone={entity.metrics.dnsAvgUs > 10000 ? 'crit' : entity.metrics.dnsAvgUs > 5000 ? 'warn' : undefined} />
                                    <Row label="Max latency" value={formatMs(entity.metrics.dnsMaxUs)} />
                                    <Row label="Queries" value={entity.metrics.dnsEvents} />
                                </section>
                                <section className="tp-section">
                                    <h4>TCP</h4>
                                    <Row label="Smoothed RTT" value={formatMs(entity.metrics.srttUs)} />
                                    <Row label="Retransmissions" value={entity.metrics.retransmissions} tone={entity.metrics.retransmissions > 5 ? 'warn' : undefined} />
                                    <Row label="Packet loss" value={entity.metrics.packetLoss} tone={entity.metrics.packetLoss > 3 ? 'crit' : undefined} />
                                    <Row label="Bad handshakes" value={entity.metrics.badHandshakes} />
                                    <Row label="Events" value={entity.metrics.tcpEvents} />
                                </section>
                                <section className="tp-section">
                                    <h4>CPU scheduling</h4>
                                    <Row label="Avg run-queue wait" value={formatMs(entity.metrics.runqueueAvgUs)} />
                                    <Row label="Max run-queue wait" value={formatMs(entity.metrics.runqueueMaxUs)} />
                                    <Row label="Starvation events" value={entity.metrics.cpuStarvation} tone={entity.metrics.cpuStarvation > 10 ? 'warn' : undefined} />
                                </section>
                            </>
                        ) : (
                            <section className="tp-section">
                                <p className="tp-muted">No eBPF metrics for this pod yet. The daemon on its node may still be warming up.</p>
                            </section>
                        )}
                    </>
                )}

                {entity.kind === 'service' && (
                    <section className="tp-section">
                        <h4>Service</h4>
                        <Row label="ClusterIP" value={entity.clusterIp || '—'} />
                        <Row label="Type" value={entity.type} />
                        <h4>Backends <span className="tp-count">{entity.backendIds.length}</span></h4>
                        {entity.backendIds.length === 0 && <p className="tp-muted">The selector matches no running pod. Traffic to this service has nowhere to go.</p>}
                        <ul className="tp-linklist">
                            {entity.backendIds.map((pid) => {
                                const pod = graph.pods.get(pid);
                                return (
                                    <li key={pid}>
                                        <button type="button" className="tp-link" onClick={() => onSelect(pid)}>
                                            <span className={`tp-dot tone-${pod?.tone ?? 'idle'}`} />
                                            {pod?.name ?? pid}
                                            <small>{pod?.node}</small>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                )}

                {entity.kind === 'node' && (
                    <section className="tp-section">
                        <h4>Node</h4>
                        <Row label="Status" value={entity.status} tone={entity.tone === 'crit' ? 'crit' : entity.tone === 'warn' ? 'warn' : undefined} />
                        {entity.freshness && <Row label="Telemetry" value={entity.freshness} tone={entity.freshness === 'offline' ? 'crit' : entity.freshness === 'stale' ? 'warn' : undefined} />}
                        {entity.kernel && <Row label="Kernel" value={entity.kernel} />}
                        {entity.os && <Row label="OS" value={entity.os} />}
                        <h4>Pods <span className="tp-count">{entity.podIds.length}</span></h4>
                        <ul className="tp-linklist">
                            {entity.podIds.map((pid) => {
                                const pod = graph.pods.get(pid);
                                return (
                                    <li key={pid}>
                                        <button type="button" className="tp-link" onClick={() => onSelect(pid)}>
                                            <span className={`tp-dot tone-${pod?.tone ?? 'idle'}`} />
                                            {pod?.name ?? pid}
                                            <small>{pod?.namespace}</small>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                )}

                {entity.kind === 'external' && (
                    <section className="tp-section">
                        <h4>External endpoint</h4>
                        <Row label="Address" value={entity.ip} />
                        <p className="tp-muted">Not a pod on the reporting node, or not a known service IP. Could be a node, an off-cluster host, or a pod the daemon has not mapped yet.</p>
                    </section>
                )}

                {entity.kind !== 'node' && (
                    <section className="tp-section">
                        <h4>Routes <span className="tp-count">{related.length}</span></h4>
                        {related.length === 0 && <p className="tp-muted">No routes touch this {entity.kind}.</p>}
                        {outbound.length > 0 && (
                            <>
                                <h5>Outbound</h5>
                                <ul className="tp-linklist">
                                    {outbound.map((r) => (
                                        <li key={r.id}>
                                            <button type="button" className="tp-link" onClick={() => onSelect(r.to)}>
                                                <span className={`tp-kind kind-${r.kind}`}>{r.kind}</span>
                                                {entityLabel(graph, r.to)}
                                                {r.kind === 'tcp' && <small>{formatMs(r.srttUs)}</small>}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </>
                        )}
                        {inbound.length > 0 && (
                            <>
                                <h5>Inbound</h5>
                                <ul className="tp-linklist">
                                    {inbound.map((r) => (
                                        <li key={r.id}>
                                            <button type="button" className="tp-link" onClick={() => onSelect(r.from)}>
                                                <span className={`tp-kind kind-${r.kind}`}>{r.kind}</span>
                                                {entityLabel(graph, r.from)}
                                                {r.kind === 'tcp' && <small>{formatMs(r.srttUs)}</small>}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </>
                        )}
                    </section>
                )}
            </div>

            {entity.kind === 'pod' && (
                <footer className="tp-details-actions">
                    <button type="button" className="tp-btn" onClick={() => onViewLogs(entity)}><FiTerminal /> View logs</button>
                    <button type="button" className="tp-btn is-warning" onClick={() => onRestart(entity)} disabled={restarting}>
                        <FiRotateCw className={restarting ? 'tp-spin' : undefined} /> {restarting ? 'Restarting…' : 'Restart pod'}
                    </button>
                </footer>
            )}
        </aside>
    );
}

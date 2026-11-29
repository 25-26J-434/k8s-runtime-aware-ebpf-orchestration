import { Fragment, useState } from 'react';
import { Donut, Pill } from './ui';
import { STATUS, type StatusName } from './ui/palette';

const map: Record<string, StatusName> = { healthy: 'good', degraded: 'warning', unhealthy: 'critical' };
const label: Record<string, string> = { healthy: 'Healthy', degraded: 'Degraded', unhealthy: 'Unhealthy' };

/** Keeps only services that have an endpoint on the selected node and recounts them for it. */
export function servicesOnNode(metrics: any, podDetails: any): Record<string, any> {
    const keys = new Set<string>(Object.keys(metrics?.pods ?? {}));
    Object.entries(podDetails?.pods ?? {}).forEach(([k, p]: [string, any]) => {
        if (p.node_name === metrics?.node_name) keys.add(k);
    });
    const byName = new Map<string, string[]>();
    keys.forEach((k) => {
        const [n, name] = k.split('/');
        byName.set(name, [...(byName.get(name) ?? []), n]);
    });
    const out: Record<string, any> = {};
    Object.entries(metrics?.service_health?.service_details ?? {}).forEach(([key, svc]: [string, any]) => {
        const eps = Object.entries(svc.endpoint_health ?? {}).filter(([, e]: [string, any]) => {
            const spaces = e.pod_name ? byName.get(e.pod_name) : undefined;
            return spaces && (spaces.includes(svc.namespace ?? key.split('/')[0]) || spaces.length === 1);
        });
        if (!eps.length) return;
        const ready = eps.filter(([, e]: [string, any]) => e.status === 'ready').length;
        out[key] = {
            ...svc, endpoint_health: Object.fromEntries(eps), total_endpoints: eps.length, ready_endpoints: ready,
            status: ready === 0 ? 'unhealthy' : ready === eps.length ? 'healthy' : 'degraded',
        };
    });
    return out;
}

export function ServiceHealthDonut({ services }: { services: Record<string, any> }) {
    const all = Object.values(services);
    const count = (s: string) => all.filter((x) => x.status === s).length;
    return (
        <Donut label="Services by status" center={<><b>{all.length}</b><span>services</span></>}
            parts={(['healthy', 'degraded', 'unhealthy'] as const).map((s) => ({ label: label[s], value: count(s), color: STATUS[map[s]] }))} />
    );
}

export function ServiceHealthTable({ services }: { services: Record<string, any> }) {
    const [open, setOpen] = useState<string | null>(null);
    const entries = Object.entries(services);
    if (!entries.length) return <div className="ke-empty">No services have endpoints on this node.</div>;
    return (
        <div className="ke-table-wrap">
            <table className="ke-table">
                <thead><tr><th>Service</th><th>Namespace</th><th>Type</th><th>Status</th><th>Endpoints ready</th><th>Last check</th></tr></thead>
                <tbody>
                    {entries.map(([key, s]) => (
                        <Fragment key={key}>
                            <tr className={`ke-pod-row ${open === key ? 'open' : ''}`} onClick={() => setOpen(open === key ? null : key)}>
                                <td><button type="button" className="ke-podname" aria-expanded={open === key}>
                                    <span className={`ke-chevron ${open === key ? 'open' : ''}`} aria-hidden>▸</span>
                                    <span><b>{s.name}</b><em>{s.cluster_ip}</em></span></button></td>
                                <td>{s.namespace}</td><td>{s.type || 'ClusterIP'}</td>
                                <td><Pill status={map[s.status] ?? 'idle'}>{label[s.status] ?? s.status}</Pill></td>
                                <td>
                                    {s.ready_endpoints} / {s.total_endpoints}
                                    <div className="ke-cellbar"><div style={{ width: `${(s.ready_endpoints / s.total_endpoints) * 100}%`, background: STATUS[map[s.status] ?? 'idle'] }} /></div>
                                </td>
                                <td>{s.last_check ? new Date(s.last_check).toLocaleTimeString() : '—'}</td>
                            </tr>
                            {open === key && (
                                <tr className="ke-pod-detail"><td colSpan={6}>
                                    <div className="ke-endpoints">
                                        {Object.entries(s.endpoint_health).map(([ek, e]: [string, any]) => (
                                            <div className="ke-endpoint" key={ek}>
                                                <div><b>{e.pod_name || 'Unknown pod'}</b><em>{e.pod_ip}</em></div>
                                                <Pill status={e.status === 'ready' ? 'good' : 'critical'}>{e.status === 'ready' ? 'Ready' : 'Not ready'}</Pill>
                                                <span>HTTP check {e.http_check ? 'passed' : 'failed'}</span>
                                                {e.latency_ms > 0 && <span>{e.latency_ms.toFixed(2)} ms</span>}
                                            </div>
                                        ))}
                                    </div>
                                </td></tr>
                            )}
                        </Fragment>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

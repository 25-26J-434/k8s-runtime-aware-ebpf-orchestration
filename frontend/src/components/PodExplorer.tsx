import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { FiSearch } from 'react-icons/fi';
import { num } from '../lib/telemetry';
import { fmtBytes, fmtCompact, fmtInt, fmtNs, fmtUs } from '../lib/format';
import { KV, Pill } from './ui';
import { STATUS, grade, type StatusName } from './ui/palette';

interface Props { pods: Record<string, any>; containers: Record<string, any>; sched: Record<string, any>; details: any }

type SortKey = 'name' | 'dns' | 'tcp' | 'retrans' | 'sched' | 'starv' | 'io' | 'bytes';

const RANK: Record<StatusName, number> = { idle: 0, good: 1, warning: 2, critical: 3 };

function Block({ title, items }: { title: string; items: [string, ReactNode][] }) {
    return <div className="ke-detail-block"><h5>{title}</h5><KV items={items} /></div>;
}

const dnsItems = (d: any): [string, ReactNode][] => [
    ['Average latency', fmtNs(num(d.avg_latency_ns))], ['Last', fmtNs(num(d.last_latency_ns))],
    ['Min', fmtNs(num(d.min_latency_ns))], ['Max', fmtNs(num(d.max_latency_ns))], ['Queries', fmtInt(d.total_events)],
];
const tcpItems = (t: any): [string, ReactNode][] => [
    ['Events', fmtInt(t.total_events)], ['Average SRTT', fmtUs(num(t.avg_srtt_us))], ['Last SRTT', fmtUs(num(t.last_srtt_us))],
    ['Min RTT', fmtUs(num(t.last_min_rtt_us))], ['Retransmissions', fmtInt(t.retransmissions)], ['Packet loss', fmtInt(t.packet_loss)],
    ['Bad handshakes', fmtInt(t.bad_handshakes)], ['CWND', fmtBytes(num(t.last_cwnd))],
];
const schedItems = (s: any): [string, ReactNode][] => [
    ['Average run queue', fmtUs(num(s.avg_runqueue_latency_us))], ['Max run queue', fmtUs(num(s.max_runqueue_latency_us))],
    ['Events', fmtInt(s.event_count ?? s.total_events)], ['Starvation', fmtInt(s.cpu_starvation_count ?? 0)],
];
const ioItems = (d: any): [string, ReactNode][] => [
    ['Operations', fmtInt(d.total_io_operations)], ['Average latency', fmtNs(num(d.avg_io_latency_ns))],
    ['Reads', fmtInt(d.total_reads)], ['Writes', fmtInt(d.total_writes)],
    ['Read / write data', `${fmtBytes(num(d.total_read_bytes))} / ${fmtBytes(num(d.total_write_bytes))}`],
    ['Total data', fmtBytes(num(d.total_io_bytes))], ['Queue depth', fmtInt(d.current_queue_depth ?? 0)],
];

export function PodExplorer({ pods, containers, sched, details }: Props) {
    const [q, setQ] = useState('');
    const [ns, setNs] = useState('all');
    const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'sched', desc: true });
    const [open, setOpen] = useState<string | null>(null);

    const rows = useMemo(() => Object.entries(pods).map(([key, p]) => {
        const [namespace, name] = key.split('/');
        const s = sched[key] ?? p.sched_latency;
        const row = {
            key, namespace, name, p, s,
            dns: num(p.dns_latency?.avg_latency_ns) !== null ? p.dns_latency.avg_latency_ns / 1000 : null,
            tcp: num(p.tcp_metrics?.total_events),
            retrans: p.tcp_metrics ? (p.tcp_metrics.retransmissions || 0) + (p.tcp_metrics.packet_loss || 0) : null,
            sched: num(s?.avg_runqueue_latency_us), starv: num(s?.cpu_starvation_count),
            io: num(p.disk_io?.avg_io_latency_ns) !== null ? p.disk_io.avg_io_latency_ns / 1000 : null,
            bytes: num(p.disk_io?.total_io_bytes),
        };
        const worst = [grade(row.dns, 10_000, 50_000), grade(row.retrans, 1, 6), grade(row.sched, 5_000, 10_000)]
            .sort((a, b) => RANK[b] - RANK[a])[0];
        return { ...row, worst };
    }), [pods, sched]);

    const namespaces = useMemo(() => [...new Set(rows.map((r) => r.namespace))].sort(), [rows]);
    const shown = useMemo(() => {
        const t = q.trim().toLowerCase();
        return rows
            .filter((r) => (ns === 'all' || r.namespace === ns) && (!t || r.key.toLowerCase().includes(t)))
            .sort((a, b) => {
                if (sort.key === 'name') return (sort.desc ? -1 : 1) * a.key.localeCompare(b.key);
                return (sort.desc ? -1 : 1) * ((a[sort.key] ?? -1) - (b[sort.key] ?? -1));
            });
    }, [rows, q, ns, sort]);

    const maxOf = (k: 'dns' | 'sched' | 'io') => Math.max(1, ...shown.map((r) => r[k] ?? 0));
    const maxima = { dns: maxOf('dns'), sched: maxOf('sched'), io: maxOf('io') };
    const cell = (v: number | null, max: number, status: StatusName, text: string) => (
        <td className="num">
            <span>{text}</span>
            {v !== null && (
                <div className="ke-cellbar">
                    <div style={{ width: `${Math.max(2, (Math.log10(1 + v) / Math.log10(1 + max)) * 100)}%`, background: status === 'idle' || status === 'good' ? 'var(--ke-bar)' : STATUS[status] }} />
                </div>
            )}
        </td>
    );
    const head = (key: SortKey, label: string) => (
        <th scope="col" className={key === 'name' ? '' : 'num'} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
            <button type="button" onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key !== 'name' })}>
                {label}{sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : ''}
            </button>
        </th>
    );

    return (
        <div className="ke-pods">
            <div className="ke-filters">
                <label className="ke-search"><FiSearch aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pods" aria-label="Search pods" /></label>
                <select className="ke-select" value={ns} onChange={(e) => setNs(e.target.value)} aria-label="Namespace">
                    <option value="all">All namespaces</option>
                    {namespaces.map((n) => <option key={n}>{n}</option>)}
                </select>
                <span className="ke-count">{shown.length} of {rows.length} pods</span>
            </div>
            <div className="ke-table-wrap">
                <table className="ke-table">
                    <thead><tr>
                        {head('name', 'Pod')}{head('dns', 'DNS avg')}{head('tcp', 'TCP events')}{head('retrans', 'Retrans + loss')}
                        {head('sched', 'Run queue avg')}{head('starv', 'Starvation')}{head('io', 'Disk latency')}{head('bytes', 'Disk data')}
                    </tr></thead>
                    <tbody>
                        {shown.map((r) => {
                            const d = details?.pods?.[r.key];
                            const isOpen = open === r.key;
                            return (
                                <Fragment key={r.key}>
                                    <tr className={`ke-pod-row ${isOpen ? 'open' : ''}`} onClick={() => setOpen(isOpen ? null : r.key)}>
                                        <td>
                                            <button type="button" className="ke-podname" aria-expanded={isOpen}>
                                                <span className={`ke-chevron ${isOpen ? 'open' : ''}`} aria-hidden>▸</span>
                                                <i className="ke-dot" style={{ background: STATUS[r.worst] }} title={r.worst} />
                                                <span><b>{r.name}</b><em>{r.namespace}</em></span>
                                            </button>
                                        </td>
                                        {cell(r.dns, maxima.dns, grade(r.dns, 10_000, 50_000), fmtUs(r.dns))}
                                        <td className="num">{fmtCompact(r.tcp)}</td>
                                        <td className="num">{fmtInt(r.retrans)}</td>
                                        {cell(r.sched, maxima.sched, grade(r.sched, 5_000, 10_000), fmtUs(r.sched))}
                                        <td className="num">{fmtInt(r.starv)}</td>
                                        {cell(r.io, maxima.io, 'idle', fmtUs(r.io))}
                                        <td className="num">{fmtBytes(r.bytes)}</td>
                                    </tr>
                                    {isOpen && (
                                        <tr className="ke-pod-detail"><td colSpan={8}>
                                            <div className="ke-detail-grid">
                                                {r.p.dns_latency && <Block title="DNS" items={dnsItems(r.p.dns_latency)} />}
                                                {r.p.tcp_metrics && <Block title="TCP" items={tcpItems(r.p.tcp_metrics)} />}
                                                {r.s && <Block title="CPU scheduling" items={schedItems(r.s)} />}
                                                {r.p.disk_io && <Block title="Disk I/O" items={ioItems(r.p.disk_io)} />}
                                                {d && <Block title="Pod" items={[
                                                    ['Status', d.status], ['Pod IP', d.pod_ip || '—'], ['Node', d.node_name],
                                                    ['Created', d.created_at ? new Date(d.created_at).toLocaleString() : '—'],
                                                    ['CPU requested', d.total_cpu_requested || '—'], ['Memory requested', d.total_memory_requested || '—'],
                                                ]} />}
                                            </div>
                                            {d?.containers?.length > 0 && (
                                                <div className="ke-containers">
                                                    <h5>Containers ({d.containers.length})</h5>
                                                    {d.containers.map((c: any) => {
                                                        const m = containers[`${r.key}/${c.name}`] ?? {};
                                                        const has = m.dns_latency || m.tcp_metrics || m.sched_latency || m.disk_io;
                                                        return (
                                                            <div className="ke-container" key={c.name}>
                                                                <div className="ke-container-head">
                                                                    <b>{c.name}</b>
                                                                    <Pill status={c.ready ? 'good' : 'warning'}>{c.ready ? 'Ready' : 'Not ready'}</Pill>
                                                                    <span>{c.state}</span><span>Restarts {c.restart_count}</span>
                                                                    <span>CPU {c.resources?.requests?.cpu || '—'} / limit {c.resources?.limits?.cpu || '—'}</span>
                                                                    <span>Memory {c.resources?.requests?.memory || '—'} / limit {c.resources?.limits?.memory || '—'}</span>
                                                                    <code>{c.image}</code>
                                                                </div>
                                                                {has ? (
                                                                    <div className="ke-detail-grid">
                                                                        {m.dns_latency && <Block title="DNS" items={dnsItems(m.dns_latency)} />}
                                                                        {m.tcp_metrics && <Block title="TCP" items={tcpItems(m.tcp_metrics)} />}
                                                                        {m.sched_latency && <Block title="CPU scheduling" items={schedItems(m.sched_latency)} />}
                                                                        {m.disk_io && <Block title="Disk I/O" items={ioItems(m.disk_io)} />}
                                                                    </div>
                                                                ) : <p className="ke-muted">No eBPF metrics for this container yet.</p>}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </td></tr>
                                    )}
                                </Fragment>
                            );
                        })}
                        {shown.length === 0 && <tr><td colSpan={8}><div className="ke-empty">No pods match this filter.</div></td></tr>}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

import { useState, type ReactNode } from 'react';
import { PodExplorer } from './PodExplorer';
import { Pill } from './ui';
import { grade, STATUS, type StatusName } from './ui/palette';
import { num } from '../lib/telemetry';
import { fmtBytes, fmtInt, fmtNs, fmtUs } from '../lib/format';

interface Props {
    pods: Record<string, any>;
    containers: Record<string, any>;
    sched: Record<string, any>;
    details: any;
    nodes: { key: string; name: string; ip: string }[];
    nodeKey: string | null;
    onNode: (key: string) => void;
    pod: string;
    onPod: (key: string) => void;
}

type Cell = [label: string, value: ReactNode, status?: StatusName];

/** "idle" and "good" stay in the normal text colour: only problems are coloured. */
const tone = (s?: StatusName) => (s === 'warning' || s === 'critical' ? { color: STATUS[s] } : undefined);

function Metrics({ title, cells }: { title: string; cells: Cell[] }) {
    return (
        <section className="kp-block">
            <h5>{title}</h5>
            <dl>{cells.map(([l, v, s]) => <div key={l}><dt>{l}</dt><dd style={tone(s)}>{v}</dd></div>)}</dl>
        </section>
    );
}

const us = (ns: any) => { const v = num(ns); return v === null ? null : v / 1000; };

const dnsCells = (d: any, full = false): Cell[] => [
    ['Avg Latency', fmtNs(num(d.avg_latency_ns)), grade(us(d.avg_latency_ns), 10_000, 50_000)],
    [full ? 'Total Queries' : 'Events', fmtInt(d.total_events)],
    ['Min', fmtNs(num(d.min_latency_ns))],
    ['Max', fmtNs(num(d.max_latency_ns))],
    ...(full ? [['Last', fmtNs(num(d.last_latency_ns))] as Cell] : []),
];
const tcpCells = (t: any, full = false): Cell[] => [
    ['Connections', fmtInt(t.total_events || 0)],
    ['Events', fmtInt(t.total_events || 0)],
    ['Retransmits', fmtInt(t.retransmissions || 0), grade(t.retransmissions || 0, 1, 6)],
    ['Avg SRTT', fmtUs(num(t.avg_srtt_us))],
    ...(full ? ([
        ['Last SRTT', fmtUs(num(t.last_srtt_us))], ['Min RTT', fmtUs(num(t.last_min_rtt_us))],
        ['Packet Loss', fmtInt(t.packet_loss || 0), grade(t.packet_loss || 0, 1, 4)],
        ['Bad Handshakes', fmtInt(t.bad_handshakes || 0), grade(t.bad_handshakes || 0, 1, 6)], ['CWND', fmtBytes(num(t.last_cwnd))],
    ] as Cell[]) : []),
];
const schedCells = (s: any): Cell[] => [
    ['Avg Latency', fmtUs(num(s.avg_runqueue_latency_us)), grade(num(s.avg_runqueue_latency_us), 5_000, 10_000)],
    ['Events', fmtInt(s.event_count ?? s.total_events ?? 0)],
    ['Max Latency', fmtUs(num(s.max_runqueue_latency_us))],
    ['Starvation', fmtInt(s.cpu_starvation_count || 0), grade(s.cpu_starvation_count || 0, 1, 20)],
];
const ioCells = (d: any): Cell[] => [
    ['Total Operations', fmtInt(d.total_io_operations || 0)],
    ['Avg Latency', fmtNs(num(d.avg_io_latency_ns))],
    ['Reads', fmtInt(d.total_reads || 0)],
    ['Writes', fmtInt(d.total_writes || 0)],
    ['Data Transferred', fmtBytes(num(d.total_io_bytes))],
    ['Queue Depth', fmtInt(d.current_queue_depth || 0)],
];

function PodBlocks({ p, s, full }: { p: any; s: any; full?: boolean }) {
    return (
        <div className="kp-blocks">
            {p.dns_latency && <Metrics title="DNS Metrics" cells={dnsCells(p.dns_latency, full)} />}
            {p.tcp_metrics?.total_events > 0 && <Metrics title="TCP Metrics" cells={tcpCells(p.tcp_metrics, full)} />}
            {s ? <Metrics title="CPU Scheduling" cells={schedCells(s)} />
                : <section className="kp-block"><h5>CPU Scheduling</h5><p className="kp-none">No scheduling data available yet</p></section>}
            {p.disk_io && <Metrics title="Disk I/O Performance" cells={ioCells(p.disk_io)} />}
        </div>
    );
}

function Containers({ podKey, list, metrics }: { podKey: string; list: any[]; metrics: Record<string, any> }) {
    return (
        <div className="kp-containers">
            <h4>Container Metrics <span>{list.length}</span></h4>
            <div className="kp-container-grid">
                {list.map((c) => {
                    const m = metrics[`${podKey}/${c.name}`] ?? {};
                    const any = m.dns_latency || m.tcp_metrics || m.sched_latency || m.disk_io;
                    return (
                        <article className="kp-container" key={c.name}>
                            <header>
                                <div><b>{c.name}</b>{c.image && <code title={c.image}>{c.image}</code>}</div>
                                {!c.partial && <Pill status={c.ready ? 'good' : 'warning'}>{c.ready ? 'Ready' : 'Not Ready'}</Pill>}
                            </header>
                            {!c.partial && <div className="kp-meta"><span>{c.state}</span><span>Restarts: {c.restart_count}</span></div>}
                            {any ? (
                                <div className="kp-blocks">
                                    {m.dns_latency && <Metrics title="DNS Performance" cells={dnsCells(m.dns_latency)} />}
                                    {m.tcp_metrics && <Metrics title="TCP Network" cells={tcpCells(m.tcp_metrics)} />}
                                    {m.sched_latency && <Metrics title="CPU Scheduling" cells={schedCells(m.sched_latency)} />}
                                    {m.disk_io && <Metrics title="Disk I/O" cells={ioCells(m.disk_io)} />}
                                </div>
                            ) : <p className="kp-none">No eBPF metrics available yet. Metrics will appear as the container generates activity.</p>}
                            {!c.partial && <footer>
                                <span>CPU: {c.resources?.requests?.cpu || 'N/A'}</span>
                                <span>Memory: {c.resources?.requests?.memory || 'N/A'}</span>
                            </footer>}
                        </article>
                    );
                })}
            </div>
        </div>
    );
}

/**
 * Pod details only cover the node the API is served from. For pods on other nodes, list the
 * containers the telemetry itself reports; image, state and resources are then unknown.
 */
function containersOf(key: string, details: any, metrics: Record<string, any>): any[] {
    const known = details?.pods?.[key]?.containers;
    if (known?.length) return known;
    return Object.keys(metrics).filter((k) => k.startsWith(`${key}/`)).map((k) => ({ name: k.slice(key.length + 1), partial: true }));
}

export function PodMetrics({ pods, containers, sched, details, nodes, nodeKey, onNode, pod, onPod }: Props) {
    const [view, setView] = useState<'cards' | 'table'>(() => (localStorage.getItem('ke-pod-view') === 'table' ? 'table' : 'cards'));
    const choose = (v: 'cards' | 'table') => { setView(v); localStorage.setItem('ke-pod-view', v); };
    const keys = Object.keys(pods).sort();
    const selected = pod !== 'all' && pods[pod] ? pod : null;

    const card = (key: string) => {
        const [ns, name] = key.split('/');
        const p = pods[key];
        const s = sched[key] ?? p.sched_latency;
        const list = containersOf(key, details, containers);
        return (
            <article className="kp-card" key={key}>
                <header>
                    <button type="button" onClick={() => onPod(key)} title="Show this pod only"><span>{ns}</span><b>{name}</b></button>
                    <Pill status="good">Active</Pill>
                </header>
                <PodBlocks p={p} s={s} />
                {list.length > 0 && <Containers podKey={key} list={list} metrics={containers} />}
            </article>
        );
    };

    const single = (key: string) => {
        const [ns, name] = key.split('/');
        const p = pods[key];
        const s = sched[key] ?? p.sched_latency;
        const d = details?.pods?.[key];
        const list = containersOf(key, details, containers);
        const top: [string, string, string[]][] = [];
        if (p.dns_latency) top.push(['DNS Performance', fmtNs(num(p.dns_latency.avg_latency_ns)), [`Min ${fmtNs(num(p.dns_latency.min_latency_ns))}`, `Max ${fmtNs(num(p.dns_latency.max_latency_ns))}`, `Events ${fmtInt(p.dns_latency.total_events)}`]]);
        if (p.tcp_metrics?.total_events > 0) top.push(['TCP Metrics', fmtUs(num(p.tcp_metrics.avg_srtt_us)), [`Connections ${fmtInt(p.tcp_metrics.total_events)}`, `Retrans ${fmtInt(p.tcp_metrics.retransmissions || 0)}`, `Loss ${fmtInt(p.tcp_metrics.packet_loss || 0)}`]]);
        if (s) top.push(['CPU Scheduling', fmtUs(num(s.avg_runqueue_latency_us)), [`Max ${fmtUs(num(s.max_runqueue_latency_us))}`, `Events ${fmtInt(s.event_count ?? s.total_events ?? 0)}`, `Starvation ${fmtInt(s.cpu_starvation_count || 0)}`]]);
        if (p.disk_io) top.push(['Disk I/O', `${fmtInt(p.disk_io.total_io_operations || 0)} ops`, [`Latency ${fmtNs(num(p.disk_io.avg_io_latency_ns))}`, `Data ${fmtBytes(num(p.disk_io.total_io_bytes))}`, `Queue ${fmtInt(p.disk_io.current_queue_depth || 0)}`]]);
        return (
            <article className="kp-card kp-single">
                <header>
                    <div className="kp-name"><span>{ns}</span><b>{name}</b></div>
                    <button type="button" className="ke-btn" onClick={() => onPod('all')}>View All Pods</button>
                </header>
                {d && <div className="kp-meta"><span>{d.status}</span><span>Pod IP {d.pod_ip || 'N/A'}</span><span>{d.node_name}</span><span>CPU {d.total_cpu_requested || 'N/A'}</span><span>Memory {d.total_memory_requested || 'N/A'}</span></div>}
                <div className="kp-overview">
                    {top.map(([t, v, sub]) => <div key={t}><span>{t}</span><b>{v}</b><p>{sub.map((x) => <i key={x}>{x}</i>)}</p></div>)}
                </div>
                <PodBlocks p={p} s={s} full />
                {list.length > 0 && <Containers podKey={key} list={list} metrics={containers} />}
            </article>
        );
    };

    return (
        <div className="kp">
            <div className="kp-bar">
                <label className="kc-field">Node
                    <select className="ke-select" value={nodeKey ?? ''} onChange={(e) => onNode(e.target.value)}>
                        {nodes.map((n) => <option key={n.key} value={n.key}>{n.name}{n.ip ? ` (${n.ip})` : ''}</option>)}
                    </select>
                </label>
                <label className="kc-field">Filter Pod
                    <select className="ke-select kp-podselect" value={selected ?? 'all'} onChange={(e) => onPod(e.target.value)}>
                        <option value="all">All Pods ({keys.length})</option>
                        {keys.map((k) => <option key={k} value={k}>{k}</option>)}
                    </select>
                </label>
                {!selected && (
                    <div className="ke-seg kp-view" role="group" aria-label="View">
                        {(['cards', 'table'] as const).map((v) => <button key={v} type="button" aria-pressed={view === v} className={view === v ? 'active' : ''} onClick={() => choose(v)}>{v === 'cards' ? 'Cards' : 'Table'}</button>)}
                    </div>
                )}
            </div>
            {selected ? single(selected)
                : view === 'table' ? <div className="ke-panel"><PodExplorer pods={pods} containers={containers} sched={sched} details={details} /></div>
                    : keys.length ? <div className="kp-grid">{keys.map(card)}</div> : <div className="ke-empty">No pods are reporting eBPF metrics on this node yet.</div>}
        </div>
    );
}

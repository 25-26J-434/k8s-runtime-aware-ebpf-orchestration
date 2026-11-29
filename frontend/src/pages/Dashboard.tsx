import { useEffect, useMemo, useRef, useState } from 'react';
import { FiPause, FiPlay } from 'react-icons/fi';
import { useMetrics } from '../hooks/useMetrics';
import { useClusterInfo } from '../hooks/useClusterInfo';
import { usePodDetails } from '../hooks/usePodDetails';
import { SystemHealth } from '../components/SystemHealth';
import { TopPerformers } from '../components/TopPerformers';
import { PodMetrics } from '../components/PodMetrics';
import { ServiceHealthDonut, ServiceHealthTable, servicesOnNode } from '../components/ServiceHealth';
import { BarList, KV, Panel, Pill, Row, Sparkline, StatTile, type BarItem } from '../components/ui';
import { TimeSeries, type SeriesDef } from '../components/ui/TimeSeries';
import { SERIES, STATUS, grade } from '../components/ui/palette';
import { getNodeSnapshots, num, useTelemetryVersion, type Sample, type SeriesKey } from '../lib/telemetry';
import { fmtBps, fmtBytes, fmtCompact, fmtInt, fmtNs, fmtNum, fmtPct, fmtRate, fmtUs } from '../lib/format';

const SECTIONS = [
    { id: 'health', label: 'System Health' },
    { id: 'node-metrics', label: 'Nodes' },
    { id: 'system', label: 'System' },
    { id: 'dns', label: 'DNS' },
    { id: 'tcp', label: 'TCP' },
    { id: 'disk-io', label: 'Disk I/O' },
    { id: 'cpu-scheduling', label: 'CPU Scheduling' },
    { id: 'performance', label: 'Performance' },
    { id: 'pod-metrics', label: 'Pods' },
    { id: 'services', label: 'Services' },
];

const WINDOWS = [
    { label: '5m', ms: 5 * 60_000 }, { label: '15m', ms: 15 * 60_000 },
    { label: '30m', ms: 30 * 60_000 }, { label: '1h', ms: 60 * 60_000 },
];

const CPU_MEM: SeriesDef[] = [{ key: 'cpu', label: 'CPU' }, { key: 'mem', label: 'Memory' }];
const LOAD: SeriesDef[] = [{ key: 'load1', label: '1 min' }, { key: 'load5', label: '5 min' }, { key: 'load15', label: '15 min' }];
const DNS_LAT: SeriesDef[] = [{ key: 'dnsAvg', label: 'Interval average' }, { key: 'dnsLast', label: 'Last query' }];
const DNS_RATE: SeriesDef[] = [{ key: 'dnsRate', label: 'Queries' }];
const RTT: SeriesDef[] = [{ key: 'srtt', label: 'Smoothed RTT' }, { key: 'minRtt', label: 'Min RTT' }];
const TCP_ISSUES: SeriesDef[] = [{ key: 'retransRate', label: 'Retransmissions', color: SERIES[2] }, { key: 'lossRate', label: 'Packet loss', color: SERIES[4] }];
const TCP_RATE: SeriesDef[] = [{ key: 'tcpRate', label: 'TCP events' }];
const DISK_BPS: SeriesDef[] = [{ key: 'readBps', label: 'Read' }, { key: 'writeBps', label: 'Write' }];
const DISK_IOPS: SeriesDef[] = [{ key: 'readIops', label: 'Reads' }, { key: 'writeIops', label: 'Writes' }];
const RUNQ: SeriesDef[] = [{ key: 'rqP50', label: 'P50' }, { key: 'rqP95', label: 'P95' }, { key: 'rqP99', label: 'P99' }];
const STARVE: SeriesDef[] = [{ key: 'starvationRate', label: 'Starvation events', color: SERIES[4] }];

const series = (s: Sample[], k: SeriesKey) => s.map((x) => x[k]);
const latest = (s: Sample[], k: SeriesKey) => (s.length ? s[s.length - 1][k] : null);
const share = (n: number, total: number) => (total > 0 ? `${((n / total) * 100).toFixed(2)}% of events` : 'No events yet');

export function Dashboard() {
    const [nodeKey, setNodeKey] = useState<string | null>(() => localStorage.getItem('selectedNodeKey'));
    const { metrics: liveMetrics, loading, error, availableNodes } = useMetrics(5000, nodeKey);
    const cluster = useClusterInfo(10000);
    const { data: podDetails } = usePodDetails(10000);
    const [windowMs, setWindowMs] = useState(WINDOWS[1].ms);
    const [paused, setPaused] = useState(false);
    const [pod, setPod] = useState('all');
    const [active, setActive] = useState('health');
    const version = useTelemetryVersion();

    useEffect(() => {
        if (availableNodes.length && !availableNodes.some((n) => n.key === nodeKey)) setNodeKey(availableNodes[0].key);
    }, [availableNodes, nodeKey]);
    const pickNode = (k: string) => { setNodeKey(k); localStorage.setItem('selectedNodeKey', k); };

    // Pausing freezes the view; the stream keeps recording underneath.
    const frozen = useRef<{ metrics: typeof liveMetrics; nodes: ReturnType<typeof getNodeSnapshots> } | null>(null);
    const liveNodes = useMemo(() => getNodeSnapshots(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!paused) frozen.current = { metrics: liveMetrics, nodes: liveNodes };
    const metrics = frozen.current?.metrics ?? liveMetrics;
    const nodes = frozen.current?.nodes ?? liveNodes;
    const selectNode = (k: string) => { if (paused) setPaused(false); setPod('all'); pickNode(k); };
    const nodeOptions = availableNodes.slice().sort((a, b) => a.name.localeCompare(b.name));
    const samples = useMemo(() => nodes.find((n) => n.key === nodeKey)?.samples ?? [], [nodes, nodeKey]);

    // Highlight the section in view.
    useEffect(() => {
        const onScroll = () => {
            let cur = SECTIONS[0].id;
            document.querySelectorAll<HTMLElement>('[data-section]').forEach((el) => {
                if (el.getBoundingClientRect().top < 190) cur = el.id;
            });
            setActive(cur);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => window.removeEventListener('scroll', onScroll);
    }, []);
    const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    if (error) return <div className="ke-state"><h2>Connection error</h2><p>{error.message}</p><p>Check that the eBPF daemon is running and reachable.</p></div>;
    if (loading && !metrics) return <div className="ke-state"><span className="ke-scan big" /><h2>Connecting to the eBPF daemon</h2><p>Waiting for the first telemetry snapshot.</p></div>;
    if (!metrics) return null;

    const sys = metrics.node_system;
    const dns = metrics.dns;
    const tcp = metrics.tcp;
    const io = sys?.disk_io;
    const rq = metrics.sched_latency?.node_metrics;
    const schedPods: Record<string, any> = metrics.sched_latency?.pod_metrics ?? {};
    const pods: Record<string, any> = metrics.pods ?? {};
    const containers: Record<string, any> = metrics.containers ?? {};
    const services = servicesOnNode(metrics, podDetails);
    const svcList = Object.values(services);
    const ts = { samples, windowMs };

    const bars = (pick: (p: any, key: string) => number | null, warn = Infinity, crit = Infinity): BarItem[] =>
        Object.entries(pods)
            .map(([key, p]) => ({ key, v: pick(p, key) }))
            .filter((x): x is { key: string; v: number } => x.v !== null && x.v > 0)
            .sort((a, b) => b.v - a.v).slice(0, 7)
            .map(({ key, v }) => {
                const [ns, name] = key.split('/');
                return { key, label: name, sub: ns, value: v, status: warn === Infinity ? undefined : grade(v, warn, crit) };
            });
    const usOf = (ns: any) => { const v = num(ns); return v === null ? null : v / 1000; };
    const dnsBars = bars((p) => usOf(p.dns_latency?.avg_latency_ns), 10_000, 50_000);
    const tcpBars = bars((p) => (p.tcp_metrics ? (p.tcp_metrics.retransmissions || 0) + (p.tcp_metrics.packet_loss || 0) : null), 1, 6);
    const ioBars = bars((p) => num(p.disk_io?.total_io_bytes));
    const rqBars = bars((p, k) => num((schedPods[k] ?? p.sched_latency)?.avg_runqueue_latency_us), 5_000, 10_000);
    const dnsPodAvgs = Object.values(pods).map((p) => usOf(p.dns_latency?.avg_latency_ns)).filter((v): v is number => v !== null).sort((a, b) => a - b);
    const pctl = (p: number) => (dnsPodAvgs.length ? dnsPodAvgs[Math.max(0, Math.ceil(p * dnsPodAvgs.length) - 1)] : null);
    const states = Object.entries((nodes.find((n) => n.key === nodeKey)?.raw?.node?.tcp_metrics?.state_transitions ?? {}) as Record<string, number>)
        .sort((a, b) => b[1] - a[1]);
    const events = (tcp?.recent_events ?? []).slice().reverse().slice(0, 20);
    const eventsPerSecond = latest(samples, 'dnsRate') === null && latest(samples, 'tcpRate') === null
        ? null : (latest(samples, 'dnsRate') ?? 0) + (latest(samples, 'tcpRate') ?? 0);

    return (
        <div className="ke-dash">
            <div className="ke-toolbar">
                <div className="ke-toolbar-row">
                    <div className="ke-title"><h1>Dashboard</h1></div>
                    <div className="ke-toolbar-right">
                        <label className="kc-field">Node
                            <select className="ke-select" value={nodeKey ?? ''} onChange={(e) => selectNode(e.target.value)}>
                                {nodeOptions.map((n) => (
                                    <option key={n.key} value={n.key}>{n.name}{n.ip ? ` (${n.ip})` : ''}</option>
                                ))}
                            </select>
                        </label>
                        <label className="kc-field">Pod
                            <select className="ke-select kc-podtop" value={pods[pod] ? pod : 'all'} onChange={(e) => { setPod(e.target.value); if (e.target.value !== 'all') setTimeout(() => jump('pod-metrics'), 50); }}>
                                <option value="all">All Pods ({Object.keys(pods).length})</option>
                                {Object.keys(pods).sort().map((k) => <option key={k} value={k}>{k}</option>)}
                            </select>
                        </label>
                        <div className="ke-seg" role="group" aria-label="Time window">
                            {WINDOWS.map((w) => (
                                <button key={w.label} type="button" aria-pressed={w.ms === windowMs} className={w.ms === windowMs ? 'active' : ''} onClick={() => setWindowMs(w.ms)}>{w.label}</button>
                            ))}
                        </div>
                        <button type="button" className={`ke-btn ${paused ? 'primary' : ''}`} onClick={() => setPaused(!paused)}>
                            {paused ? <><FiPlay /> Resume</> : <><FiPause /> Pause</>}
                        </button>
                    </div>
                </div>
                <div className="ke-jump" aria-label="Sections">
                    {SECTIONS.map(({ id, label }) => (
                        <button key={id} type="button" className={active === id ? 'active' : ''} onClick={() => jump(id)}>{label}</button>
                    ))}
                </div>
            </div>

            <div className="ke-grid ke-kpis">
                <StatTile color={SERIES[0]} label="CPU" value={sys?.cpu_usage_percent} format={fmtPct} values={series(samples, 'cpu')} status={grade(sys?.cpu_usage_percent, 60, 80)} sub={`Load ${fmtNum(sys?.load_avg_1min)}`} />
                <StatTile color={SERIES[0]} label="Memory" value={sys?.memory_usage_percent} format={fmtPct} values={series(samples, 'mem')} status={grade(sys?.memory_usage_percent, 70, 85)} sub={sys ? `${fmtNum(sys.memory_used_mb / 1024, 1)} of ${fmtNum(sys.memory_total_mb / 1024, 1)} GB` : undefined} />
                <StatTile color={SERIES[0]} label="DNS queries" value={latest(samples, 'dnsRate')} format={fmtRate} values={series(samples, 'dnsRate')} sub={`Last ${fmtUs(num(dns.last_latency_us))}`} />
                <StatTile color={SERIES[0]} label="TCP retransmissions" value={latest(samples, 'retransRate')} format={fmtRate} values={series(samples, 'retransRate')} sub={`${fmtInt(tcp?.retransmissions)} total`} />
                <StatTile color={SERIES[0]} label="Disk throughput" value={latest(samples, 'readBps') === null ? null : (latest(samples, 'readBps') ?? 0) + (latest(samples, 'writeBps') ?? 0)} format={fmtBps} values={samples.map((s) => (s.readBps === null ? null : s.readBps + (s.writeBps ?? 0)))} sub={`${fmtCompact(io?.total_io_operations)} operations total`} />
                <StatTile color={SERIES[0]} label="Run queue P95" value={num(rq?.p95_runqueue_latency_us)} format={fmtUs} values={series(samples, 'rqP95')} status={grade(num(rq?.p95_runqueue_latency_us), 10_000, 50_000)} sub={`${fmtInt(rq?.cpu_starvation_count)} starvation events`} />
            </div>

            <Row id="health" title="System Health" meta="Real-time status">
                <Panel span={12} flush className="ke-syshealth"><SystemHealth metrics={metrics} eventsPerSecond={eventsPerSecond} /></Panel>
            </Row>

            <Row id="node-metrics" title="Nodes" meta={`${nodes.length} reporting, ${cluster.totalPods} pods`}>
                <Panel span={12} flush>
                    <div className="ke-table-wrap">
                        <table className="ke-table">
                            <thead><tr><th>Node name</th><th>Health</th><th>IP address</th><th>CPU</th><th>CPU trend</th><th>Memory</th><th>Memory trend</th><th className="num">eBPF active pods</th><th className="num">Active containers</th></tr></thead>
                            <tbody>
                                {nodes.map((n) => {
                                    const ns = n.raw?.node?.node_system ?? {};
                                    const score = n.raw?.health?.health_score;
                                    const cpu = num(ns.cpu_usage_percent);
                                    const mem = num(ns.memory_usage_percent);
                                    return (
                                        <tr key={n.key} className={`ke-pod-row ${n.key === nodeKey ? 'selected' : ''}`} onClick={() => selectNode(n.key)}>
                                            <td><label className="kc-radio"><input type="radio" name="node" checked={n.key === nodeKey} onChange={() => selectNode(n.key)} />{n.name}</label></td>
                                            <td>{score === undefined ? '—' : <Pill status={score >= 70 ? 'good' : score >= 40 ? 'warning' : 'critical'}>Score {score}</Pill>}</td>
                                            <td>{n.ip || '—'}</td>
                                            <td className="kc-usage">{fmtPct(cpu)}<div className="ke-cellbar"><div style={{ width: `${cpu ?? 0}%`, background: SERIES[0] }} /></div></td>
                                            <td className="kc-trend"><Sparkline values={series(n.samples, 'cpu')} color={SERIES[0]} height={26} /></td>
                                            <td className="kc-usage">{fmtPct(mem)}<div className="ke-cellbar"><div style={{ width: `${mem ?? 0}%`, background: SERIES[1] }} /></div></td>
                                            <td className="kc-trend"><Sparkline values={series(n.samples, 'mem')} color={SERIES[1]} height={26} /></td>
                                            <td className="num">{Object.keys(n.raw?.pods ?? {}).length}</td>
                                            <td className="num">{Object.keys(n.raw?.containers ?? {}).length}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </Panel>
            </Row>

            {sys && (
                <Row id="system" title="Node System" meta="CPU, memory and load">
                    <Panel title="Utilisation" span={3}>
                        <Meter label="CPU" value={sys.cpu_usage_percent} status={grade(sys.cpu_usage_percent, 60, 80)} />
                        <Meter label="Memory" value={sys.memory_usage_percent} status={grade(sys.memory_usage_percent, 70, 85)} />
                        <KV items={[['Used', `${fmtInt(sys.memory_used_mb)} MB`], ['Free', `${fmtInt(sys.memory_free_mb)} MB`], ['Total', `${fmtInt(sys.memory_total_mb)} MB`]]} />
                    </Panel>
                    <Panel title="CPU and memory" hint="Percent of node capacity" span={5}><TimeSeries {...ts} series={CPU_MEM} format={(v) => fmtPct(v)} max={100} /></Panel>
                    <Panel title="Load average" span={4}><TimeSeries {...ts} series={LOAD} format={(v) => fmtNum(v)} fill={false} /></Panel>
                </Row>
            )}

            <Row id="dns" title="DNS" meta={`${fmtInt(dns.total_events)} queries observed`}>
                <StatTile span={3} color={SERIES[0]} label="Total Events" value={dns.total_events} format={fmtInt} sub="DNS queries" />
                <StatTile span={2} color={SERIES[0]} label="Average Latency" value={num(dns.avg_latency_us)} format={fmtUs} sub="Mean response time" status={grade(num(dns.avg_latency_us), 10_000, 50_000)} />
                <StatTile span={2} color={SERIES[0]} label="Last Latency" value={num(dns.last_latency_us)} format={fmtUs} sub="Most recent query" />
                <StatTile span={2} color={SERIES[0]} label="Min Latency" value={num(dns.min_latency_us)} format={fmtUs} sub="Fastest response" />
                <StatTile span={3} color={SERIES[0]} label="Max Latency" value={num(dns.max_latency_us)} format={fmtUs} sub="Slowest response" />
                <Panel title="DNS latency" hint="Interval average and most recent query" span={7}><TimeSeries {...ts} series={DNS_LAT} format={fmtUs} /></Panel>
                <Panel title="Query rate" span={5}><TimeSeries {...ts} series={DNS_RATE} format={fmtRate} /></Panel>
                <Panel title="Latency across pods" span={3}>
                    <KV items={[['P50 of pod averages', fmtUs(pctl(0.5))], ['P95 of pod averages', fmtUs(pctl(0.95))], ['P99 of pod averages', fmtUs(pctl(0.99))], ['Pods with DNS traffic', fmtInt(dnsPodAvgs.length)]]} />
                </Panel>
                <Panel title="Slowest pods by DNS latency" hint="Average, log scale" span={9}><div className="ke-bars-2"><BarList items={dnsBars} format={fmtUs} log empty="No pod has made a DNS query yet" /></div></Panel>
            </Row>

            {tcp && (
                <Row id="tcp" title="TCP" meta={`${fmtInt(tcp.total_events)} events observed`}>
                    <StatTile span={3} color={SERIES[0]} label="Total Events" value={tcp.total_events} format={fmtInt} sub="TCP connections" values={series(samples, 'tcpRate')} />
                    <StatTile span={3} color={SERIES[0]} label="Average SRTT" value={num(tcp.avg_srtt_us)} format={fmtUs} sub="Mean smoothed RTT" values={series(samples, 'srtt')} />
                    <StatTile span={3} color={SERIES[0]} label="Last SRTT" value={num(tcp.last_srtt_us)} format={fmtUs} sub="Most recent SRTT" values={series(samples, 'srtt')} />
                    <StatTile span={3} color={SERIES[0]} label="Min RTT" value={num(tcp.last_min_rtt_us)} format={fmtUs} sub="Minimum round trip time" values={series(samples, 'minRtt')} />
                    <StatTile span={3} color={SERIES[0]} label="Retransmissions" value={tcp.retransmissions} format={fmtInt} sub={share(tcp.retransmissions, tcp.total_events)} status={grade((tcp.retransmissions / Math.max(1, tcp.total_events)) * 100, 1, 5)} values={series(samples, 'retransRate')} />
                    <StatTile span={3} color={SERIES[0]} label="Packet Loss" value={tcp.packet_loss} format={fmtInt} sub={share(tcp.packet_loss, tcp.total_events)} status={grade((tcp.packet_loss / Math.max(1, tcp.total_events)) * 100, 0.5, 2)} values={series(samples, 'lossRate')} />
                    <StatTile span={3} color={SERIES[0]} label="Bad Handshakes" value={tcp.bad_handshakes} format={fmtInt} sub={share(tcp.bad_handshakes, tcp.total_events)} status={grade((tcp.bad_handshakes / Math.max(1, tcp.total_events)) * 100, 0.2, 1)} />
                    <StatTile span={3} color={SERIES[0]} label="Congestion Window" value={num(tcp.last_cwnd)} format={fmtBytes} sub="Last CWND" />
                    <Panel title="Retransmissions and packet loss" hint="Per second" span={6}><TimeSeries {...ts} series={TCP_ISSUES} format={fmtRate} /></Panel>
                    <Panel title="TCP event rate" span={6}><TimeSeries {...ts} series={TCP_RATE} format={fmtRate} /></Panel>
                    <Panel title="Round-trip time" span={4}><TimeSeries {...ts} series={RTT} format={fmtUs} height={180} /></Panel>
                    <Panel title="Connection state transitions" span={4}>
                        <BarList items={states.map(([k, v]) => ({ key: k, label: k, value: v }))} format={fmtCompact} empty="No transitions recorded" />
                    </Panel>
                    <Panel title="Pods with retransmissions or loss" span={4}><BarList items={tcpBars} format={fmtInt} empty="No pod has retransmissions or packet loss" /></Panel>
                    <Panel title="TCP event timeline" hint={events.length ? `Latest ${events.length} events` : undefined} span={12}>
                        {events.length === 0
                            ? <div className="ke-empty">No recent retransmission or packet loss events. New events appear here as they occur.</div>
                            : (
                                <ol className="ke-timeline">
                                    {events.map((e, i) => {
                                        const retrans = e.event_type === 'retransmission';
                                        return (
                                            <li key={`${e.timestamp}-${e.source_port}-${i}`}>
                                                <time>{new Date(e.timestamp).toLocaleTimeString([], { hour12: false })}</time>
                                                <i className="ke-dot" style={{ background: retrans ? STATUS.warning : STATUS.critical }} aria-hidden />
                                                <Pill status={retrans ? 'warning' : 'critical'}>{retrans ? 'Retransmission' : 'Packet loss'}</Pill>
                                                <span className="ke-timeline-pod">{e.pod_name !== 'unknown' ? <><b>{e.pod_name}</b> {e.namespace}</> : <b>{e.source_ip}</b>}</span>
                                                <code>{e.source_ip}:{e.source_port} → {e.dest_ip}:{e.dest_port}</code>
                                                <span>SRTT {fmtUs(num(e.srtt_us))}</span><span>Min RTT {fmtUs(num(e.min_rtt_us))}</span>
                                                <span>CWND {fmtCompact(e.cwnd)}</span>{e.retrans_count > 0 && <span>Retrans {fmtCompact(e.retrans_count)}</span>}
                                            </li>
                                        );
                                    })}
                                </ol>
                            )}
                    </Panel>
                </Row>
            )}

            {io && (
                <Row id="disk-io" title="Disk I/O" meta="Storage performance">
                    <StatTile span={2} color={SERIES[0]} label="Disk I/O Operations" value={io.total_io_operations} format={fmtCompact} sub={`Reads ${fmtCompact(io.total_reads)}, writes ${fmtCompact(io.total_writes)}`} />
                    <StatTile span={2} color={SERIES[0]} label="I/O Latency" value={num(io.avg_io_latency_ns)} format={fmtNs} sub={`Read ${fmtNs(num(io.avg_read_latency_ns))}, write ${fmtNs(num(io.avg_write_latency_ns))}`} />
                    <StatTile span={2} color={SERIES[0]} label="Data Transferred" value={num(io.total_io_bytes)} format={fmtBytes} sub={`Read ${fmtBytes(io.total_read_bytes)}, write ${fmtBytes(io.total_write_bytes)}`} />
                    <StatTile span={2} color={SERIES[0]} label="Queue Depth" value={num(io.current_queue_depth)} format={fmtCompact} sub={`Avg ${fmtCompact(io.avg_queue_depth)}, max ${fmtCompact(io.max_queue_depth)}`} />
                    <StatTile span={2} color={SERIES[0]} label="File Operations" value={num(io.total_opens)} format={fmtCompact} sub={`Opens, with ${fmtCompact(io.total_closes)} closes`} />
                    <StatTile span={2} color={SERIES[0]} label="Peak Read Latency" value={num(io.max_read_latency_ns)} format={fmtNs} sub={`Peak write ${fmtNs(num(io.max_write_latency_ns))}`} />
                    <Panel title="Throughput" span={6}><TimeSeries {...ts} series={DISK_BPS} format={fmtBps} /></Panel>
                    <Panel title="Operations" hint="Per second" span={6}><TimeSeries {...ts} series={DISK_IOPS} format={fmtRate} /></Panel>
                    <Panel title="Pods by data transferred" hint="Log scale" span={12}><div className="ke-bars-2"><BarList items={ioBars} format={fmtBytes} log /></div></Panel>
                </Row>
            )}

            <Row id="cpu-scheduling" title="CPU Scheduling" meta="Run queue performance">
                {!rq || !rq.total_events
                    ? <Panel span={12}><div className="ke-empty">No scheduler events yet.</div></Panel>
                    : (<>
                        <StatTile span={3} color={SERIES[0]} label="Avg Run Queue Latency" value={num(rq.avg_runqueue_latency_us)} format={fmtUs} sub={`P95 ${fmtUs(num(rq.p95_runqueue_latency_us))}`} status={grade(num(rq.avg_runqueue_latency_us), 5_000, 10_000)} />
                        <StatTile span={3} color={SERIES[0]} label="Max Latency" value={num(rq.max_runqueue_latency_us)} format={fmtUs} sub="Peak delay" />
                        <StatTile span={3} color={SERIES[0]} label="Min Latency" value={num(rq.min_runqueue_latency_us)} format={fmtUs} sub="Minimum delay" />
                        <StatTile span={3} color={SERIES[0]} label="P50 (Median)" value={num(rq.p50_runqueue_latency_us)} format={fmtUs} sub="50th percentile" status={grade(num(rq.p50_runqueue_latency_us), 5_000, 10_000)} />
                        <StatTile span={3} color={SERIES[0]} label="P99" value={num(rq.p99_runqueue_latency_us)} format={fmtUs} sub="99th percentile" status={grade(num(rq.p99_runqueue_latency_us), 5_000, 10_000)} />
                        <StatTile span={3} color={SERIES[0]} label="Avg CPU Time" value={num(rq.avg_cpu_time_us)} format={fmtUs} sub="Average execution time" />
                        <StatTile span={3} color={SERIES[0]} label="Total Events" value={num(rq.total_events)} format={fmtInt} sub="Scheduling samples" />
                        <StatTile span={3} color={SERIES[0]} label="CPU Starvation" value={num(rq.cpu_starvation_count)} format={fmtInt} sub="Delays over 10 ms" status={grade(num(rq.cpu_starvation_count), 1, 20)} />
                        <Panel title="Run queue latency percentiles" span={7}><TimeSeries {...ts} series={RUNQ} format={fmtUs} fill={false} /></Panel>
                        <Panel title="CPU starvation" hint="Delays over 10 ms, per second" span={5}><TimeSeries {...ts} series={STARVE} format={fmtRate} /></Panel>
                        <Panel title="Pods by run queue latency" hint="Average, log scale" span={12}><div className="ke-bars-2"><BarList items={rqBars} format={fmtUs} log empty="No per-pod scheduling data yet" /></div></Panel>
                    </>)}
            </Row>

            <Row id="performance" title="Performance Rankings" meta="Best and worst pods">
                <Panel span={12} flush><TopPerformers metrics={rankingMetrics(metrics)} /></Panel>
            </Row>

            <Row id="pod-metrics" title="Pod-Level Metrics" meta={`${Object.keys(pods).length} active`}>
                <PodMetrics pods={pods} containers={containers} sched={schedPods} details={podDetails} nodes={nodeOptions} nodeKey={nodeKey} onNode={selectNode} pod={pod} onPod={setPod} />
            </Row>

            <Row id="services" title="Service Health" meta={`${svcList.filter((s) => s.status === 'healthy').length} of ${svcList.length} healthy on ${metrics.node_name ?? 'this node'}`}>
                <Panel title="Status" span={3}><ServiceHealthDonut services={services} /></Panel>
                <Panel title="Services" hint="Select a service to see its endpoints" span={9} flush><ServiceHealthTable services={services} /></Panel>
            </Row>

            <footer className="ke-footer">
                <span>Charts cover this browser session. The daemon does not store history.</span>
                <span>{metrics.timestamp ? `Snapshot ${new Date(metrics.timestamp).toLocaleTimeString([], { hour12: false })}` : ''}</span>
            </footer>
        </div>
    );
}

/** The raw pod map holds every metric, so rankings work even when no pod has DNS data. */
function rankingMetrics(m: any) {
    return m.dns?.pods ? m : { ...m, dns: { ...m.dns, pods: {} } };
}

function Meter({ label, value, status }: { label: string; value: number; status: ReturnType<typeof grade> }) {
    return (
        <div className="kc-meter">
            <div><span>{label}</span><b>{fmtPct(value)}</b></div>
            <div className="ke-cellbar" role="meter" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
                <div style={{ width: `${value}%`, background: status === 'good' ? SERIES[0] : STATUS[status] }} />
            </div>
        </div>
    );
}

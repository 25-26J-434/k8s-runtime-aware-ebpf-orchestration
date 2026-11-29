import { Link } from 'react-router-dom';
import { FiActivity, FiArrowRight, FiGrid, FiPackage, FiShare2, FiShuffle, FiTrendingUp } from 'react-icons/fi';
import { KernelEyeCanvas } from '../components/KernelEyeCanvas';
import { useMetrics } from '../hooks/useMetrics';
import { useClusterInfo } from '../hooks/useClusterInfo';
import { getLastMessageAt, getNodeSnapshots, useTelemetryVersion } from '../lib/telemetry';
import { fmtInt } from '../lib/format';

const AREAS = [
    { to: '/dashboard', icon: FiGrid, name: 'Dashboard', text: 'DNS, TCP, disk I/O and CPU scheduling metrics for every node, pod and container.' },
    { to: '/routing', icon: FiShuffle, name: 'Routing', text: 'Policies that redirect traffic when a measured metric exceeds its threshold.' },
    { to: '/scaling', icon: FiTrendingUp, name: 'Scaling', text: 'Autoscaling rules driven by kernel telemetry, with replica limits.' },
    { to: '/health', icon: FiActivity, name: 'Health', text: 'Node and pod health scores, the reasons behind them, and live alerts.' },
    { to: '/extensions', icon: FiPackage, name: 'Extensions', text: 'Notification channels, email and alert rules.' },
    { to: '/topology', icon: FiShare2, name: 'Topology', text: 'A live map of pods and the connections observed between them.' },
];

export function Landing() {
    useMetrics(5000, null);
    useTelemetryVersion();
    const cluster = useClusterInfo(10000);
    const nodes = getNodeSnapshots();
    const live = getLastMessageAt() > 0;
    const sum = (pick: (n: any) => number | undefined) => (live ? nodes.reduce((s, n) => s + (pick(n.raw?.node ?? {}) || 0), 0) : null);

    return (
        <div className="kl">
            <header className="kl-head">
                <Link to="/" className="kl-brand"><img src="/kerneleye-mark.svg" alt="" width="30" height="30" />Kernel Eye</Link>
                <nav aria-label="Main">
                    {AREAS.map((a) => <Link key={a.to} to={a.to}>{a.name}</Link>)}
                </nav>
                <Link to="/dashboard" className="kl-btn solid">Open dashboard</Link>
            </header>

            <main>
                <section className="kl-hero">
                    <div className="kl-copy">
                        <h1>See your cluster from inside the kernel.</h1>
                        <p>Kernel Eye provides real-time Kubernetes observability with eBPF. It gives deep insight into container performance, network behavior and system resources, and uses that telemetry to route, scale and schedule workloads, with no sidecars.</p>
                        <div className="kl-actions">
                            <Link to="/dashboard" className="kl-btn solid">Open dashboard <FiArrowRight aria-hidden /></Link>
                            <Link to="/topology" className="kl-btn">View topology</Link>
                        </div>
                    </div>
                    <KernelEyeCanvas pods={cluster.totalPods} />
                </section>

                <section className="kl-live" aria-label="Live cluster figures">
                    <div className="kl-state"><i className={live ? 'on' : ''} aria-hidden />{live ? `Connected to ${cluster.cluster}` : 'Connecting to the eBPF daemon'}</div>
                    <dl>
                        <div><dt>Nodes</dt><dd>{live ? fmtInt(nodes.length) : '—'}</dd></div>
                        <div><dt>Pods</dt><dd>{cluster.totalPods ? fmtInt(cluster.totalPods) : '—'}</dd></div>
                        <div><dt>DNS queries observed</dt><dd>{fmtInt(sum((n) => n.dns_latency?.total_events))}</dd></div>
                        <div><dt>TCP events observed</dt><dd>{fmtInt(sum((n) => n.tcp_metrics?.total_events))}</dd></div>
                        <div><dt>Disk operations observed</dt><dd>{fmtInt(sum((n) => n.disk_io?.total_io_operations))}</dd></div>
                    </dl>
                </section>

                <section className="kl-areas">
                    <h2>One console for the whole cluster</h2>
                    <ul>
                        {AREAS.map(({ to, icon: Icon, name, text }) => (
                            <li key={to}><Link to={to}><Icon aria-hidden /><b>{name}</b><span>{text}</span><FiArrowRight className="kl-go" aria-hidden /></Link></li>
                        ))}
                    </ul>
                </section>
            </main>
            <footer className="kl-foot"><span>Kernel Eye</span><span>Kubernetes Runtime-Aware Orchestration, powered by eBPF</span></footer>
        </div>
    );
}

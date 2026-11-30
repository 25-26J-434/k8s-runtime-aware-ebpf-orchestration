import { Link, Outlet } from 'react-router-dom';
import { Navigation } from './Navigation';
import { ScalingToasts } from './ScalingToasts';
import { useMetrics } from '../hooks/useMetrics';
import { useClusterInfo } from '../hooks/useClusterInfo';

/** App frame. Holds the metrics stream open so history survives page changes. */
export function Shell() {
    useMetrics(5000, null);
    const cluster = useClusterInfo(10000);
    return (
        <div className="app console">
            <header className="kc-top">
                <Link to="/" className="kc-brand"><img src="/kerneleye-mark.svg" alt="" />Kernel Eye</Link>
                <div className="kc-cluster"><span>Cluster</span><b>{cluster.cluster}</b></div>
            </header>
            <Navigation />
            <div className="ke-page"><Outlet /></div>
            <ScalingToasts />
        </div>
    );
}

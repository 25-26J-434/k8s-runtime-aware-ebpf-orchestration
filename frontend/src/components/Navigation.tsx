import { Link, NavLink, useLocation } from 'react-router-dom';
import { useEffect, useState, type ComponentType } from 'react';
import {
    FiGrid, FiShuffle, FiTrendingUp, FiActivity, FiPackage, FiShare2,
    FiGlobe, FiChevronsLeft, FiChevronsRight, FiBell, FiLayers,
} from 'react-icons/fi';
import { api, type ExtensionInfo } from '../services/api';
import { getLastMessageAt, getNodeSnapshots, useTelemetryVersion } from '../lib/telemetry';
import './Navigation.css';

const MAIN: { to: string; label: string; icon: ComponentType; title: string }[] = [
    { to: '/dashboard', label: 'Dashboard', icon: FiGrid, title: 'eBPF metrics dashboard' },
    { to: '/routing', label: 'Routing', icon: FiShuffle, title: 'Routing policies and redirection' },
    { to: '/scaling', label: 'Scaling', icon: FiTrendingUp, title: 'Telemetry-driven autoscaling rules' },
    { to: '/health', label: 'Health', icon: FiActivity, title: 'Cluster health and alerts' },
    { to: '/extensions', label: 'Extensions', icon: FiPackage, title: 'Extensions and notifications' },
    { to: '/topology', label: 'Topology', icon: FiShare2, title: 'Live pod network topology' },
];

const EXT_ICONS: Record<string, ComponentType> = { notification: FiBell };
const FALLBACK: ExtensionInfo[] = [{ name: 'notification', label: 'Notification' } as ExtensionInfo];

export function Navigation() {
    const { pathname } = useLocation();
    const [extensions, setExtensions] = useState<ExtensionInfo[]>([]);
    const [collapsed, setCollapsed] = useState(() => {
        try { return localStorage.getItem('kernel-eye-nav-collapsed') === 'true'; } catch { return false; }
    });
    const [now, setNow] = useState(Date.now());
    useTelemetryVersion();

    useEffect(() => {
        api.getExtensions().then((r) => setExtensions(r.extensions ?? [])).catch(() => setExtensions([]));
        const id = setInterval(() => setNow(Date.now()), 2000);
        return () => clearInterval(id);
    }, []);

    useEffect(() => {
        document.documentElement.style.setProperty('--side-nav-width', collapsed ? '68px' : '232px');
        try { localStorage.setItem('kernel-eye-nav-collapsed', String(collapsed)); } catch { /* storage blocked */ }
    }, [collapsed]);

    const last = getLastMessageAt();
    const age = last ? Math.max(0, Math.round((now - last) / 1000)) : null;
    const live = age !== null && age < 20;
    const nodeCount = getNodeSnapshots().length;
    const onExtensions = pathname.startsWith('/extensions');

    return (
        <nav className={`ke-nav ${collapsed ? 'collapsed' : ''}`} aria-label="Main">
            <div className="ke-nav-brand">
                <Link to="/" className="ke-brand" title="Kernel Eye home">
                    <img src="/kerneleye-favicon.svg" alt="" />
                    <span>Kernel Eye</span>
                </Link>
                <button type="button" className="ke-nav-toggle" onClick={() => setCollapsed(!collapsed)}
                    aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}>
                    {collapsed ? <FiChevronsRight /> : <FiChevronsLeft />}
                </button>
            </div>

            <div className="ke-nav-links">
                {MAIN.map(({ to, label, icon: Icon, title }) => (
                    <div key={to}>
                        <NavLink to={to} title={title} className={({ isActive }) => `ke-nav-link ${isActive ? 'active' : ''}`}>
                            <Icon /><span>{label}</span>
                        </NavLink>
                        {to === '/extensions' && onExtensions && !collapsed && (
                            <div className="ke-nav-sub">
                                {(extensions.length ? extensions : FALLBACK).map((e) => {
                                    const Icon2 = EXT_ICONS[e.name] ?? FiLayers;
                                    return (
                                        <NavLink key={e.name} to={`/extensions/${e.name}`}
                                            className={({ isActive }) => `ke-nav-sublink ${isActive ? 'active' : ''}`}>
                                            <Icon2 /><span>{e.label || e.name}</span>
                                        </NavLink>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                ))}
                <div className="ke-nav-group">More</div>
                <NavLink to="/federation" title="Node-to-node federation messages"
                    className={({ isActive }) => `ke-nav-link minor ${isActive ? 'active' : ''}`}>
                    <FiGlobe /><span>Federation</span>
                </NavLink>
            </div>

            <div className={`ke-nav-status ${live ? 'live' : 'stale'}`} role="status"
                title={age === null ? 'Waiting for telemetry' : `Last update ${age}s ago`}>
                <i aria-hidden />
                <div>
                    <b>{live ? 'Live' : age === null ? 'Connecting' : 'Stale'}</b>
                    <span>{nodeCount ? `${nodeCount} node${nodeCount > 1 ? 's' : ''}` : 'No nodes yet'}{age !== null && !live ? ` · ${age}s ago` : ''}</span>
                </div>
            </div>
        </nav>
    );
}

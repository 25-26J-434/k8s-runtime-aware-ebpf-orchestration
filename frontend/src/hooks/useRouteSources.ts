import { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import type { DNATEntry, Service, TrackedConnection } from '../types/api';

export interface RouteSources {
    /** Services with the pods their selectors match. */
    services: Service[];
    /** TCP flows seen by the daemon this UI is connected to. */
    connections: TrackedConnection[];
    /** Node the connection/DNAT data was reported by, when known. */
    reportingNode: string | null;
    /** eBPF DNAT redirects installed by the routing component. */
    redirects: DNATEntry[];
    /** Whether the daemon answered the DNAT request at all (503 when the map is not loaded). */
    redirectsAvailable: boolean;
    connectionsUpdatedAt: number;
    servicesError: string | null;
    connectionsError: string | null;
}

const CONNECTIONS_POLL_MS = 3000;
const SERVICES_POLL_MS = 10000;

/**
 * Polls the three route sources the daemon exposes. Services change rarely so they are
 * refreshed slower than the live TCP table. Each source fails independently so one
 * missing endpoint does not blank the map.
 */
export function useRouteSources(enabled = true): RouteSources {
    const [state, setState] = useState<RouteSources>({
        services: [],
        connections: [],
        reportingNode: null,
        redirects: [],
        redirectsAvailable: false,
        connectionsUpdatedAt: 0,
        servicesError: null,
        connectionsError: null,
    });
    const inFlight = useRef({ connections: false, services: false });

    useEffect(() => {
        if (!enabled) return;
        let mounted = true;

        const pollServices = async () => {
            if (inFlight.current.services) return;
            inFlight.current.services = true;
            try {
                const services = await api.getServices();
                if (mounted) setState((prev) => ({ ...prev, services, servicesError: null }));
            } catch (err) {
                if (mounted) {
                    setState((prev) => ({ ...prev, servicesError: err instanceof Error ? err.message : String(err) }));
                }
            } finally {
                inFlight.current.services = false;
            }
        };

        const pollConnections = async () => {
            if (inFlight.current.connections) return;
            inFlight.current.connections = true;
            const [conns, dnat] = await Promise.allSettled([
                api.getConnectionTopology('all'),
                api.getDNATEntries(),
            ]);
            if (!mounted) {
                inFlight.current.connections = false;
                return;
            }
            setState((prev) => {
                const next = { ...prev };
                if (conns.status === 'fulfilled') {
                    next.connections = conns.value.connections ?? [];
                    next.connectionsUpdatedAt = Date.now();
                    next.connectionsError = null;
                } else {
                    next.connectionsError = conns.reason instanceof Error ? conns.reason.message : String(conns.reason);
                }
                if (dnat.status === 'fulfilled') {
                    next.redirects = dnat.value.entries ?? [];
                    next.redirectsAvailable = true;
                    next.reportingNode = dnat.value.node || prev.reportingNode;
                } else {
                    next.redirects = [];
                    next.redirectsAvailable = false;
                }
                return next;
            });
            inFlight.current.connections = false;
        };

        pollServices();
        pollConnections();
        const servicesTimer = window.setInterval(pollServices, SERVICES_POLL_MS);
        const connectionsTimer = window.setInterval(pollConnections, CONNECTIONS_POLL_MS);

        return () => {
            mounted = false;
            window.clearInterval(servicesTimer);
            window.clearInterval(connectionsTimer);
        };
    }, [enabled]);

    return state;
}

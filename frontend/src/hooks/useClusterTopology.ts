import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { topologyWebSocket } from '../services/websocket';
import type { ClusterTopology } from '../types/api';

export interface ClusterTopologyState {
    topology: ClusterTopology | null;
    /** True once at least one snapshot (socket or REST) has arrived. */
    loaded: boolean;
    error: string | null;
    updatedAt: number;
}

const FALLBACK_POLL_MS = 10000;

/**
 * Node → pod placement for the whole cluster.
 * The daemon pushes it over /ws/topology; REST fills in while the socket is down.
 */
export function useClusterTopology(): ClusterTopologyState {
    const [state, setState] = useState<ClusterTopologyState>({
        topology: null,
        loaded: false,
        error: null,
        updatedAt: 0,
    });

    useEffect(() => {
        let mounted = true;

        const apply = (topology: ClusterTopology | null | undefined) => {
            if (!mounted || !topology || !Array.isArray(topology.nodes)) return;
            setState({ topology, loaded: true, error: null, updatedAt: Date.now() });
        };

        topologyWebSocket.connect();
        topologyWebSocket.subscribe('topology', apply);

        const pollIfDisconnected = async () => {
            if (!mounted || topologyWebSocket.isConnected()) return;
            try {
                apply(await api.getClusterTopology());
            } catch (err) {
                if (!mounted) return;
                setState((prev) => ({ ...prev, error: err instanceof Error ? err.message : String(err) }));
            }
        };

        const initial = window.setTimeout(pollIfDisconnected, 1500);
        const interval = window.setInterval(pollIfDisconnected, FALLBACK_POLL_MS);

        return () => {
            mounted = false;
            window.clearTimeout(initial);
            window.clearInterval(interval);
            topologyWebSocket.unsubscribe('topology', apply);
        };
    }, []);

    return state;
}

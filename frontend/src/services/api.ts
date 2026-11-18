import type {
    MetricsResponse,
    ClusterTopology,
    Service,
    UnifiedMetricsResponse,
    RedirectionEvent,
    RedirectionEventPayload,
    CommStats,
    CommLogEntry,
    ConnectionTopologyResponse,
    DNATDumpResponse,
} from '../types/api';
import type { ScalingRule, LatestMetric, DeploymentInfo, ScalingPlacementResponse } from '../types/scaling';

/** Backend port (daemon). */
const BACKEND_PORT = (import.meta as any).env?.VITE_API_PORT || '8080';

/**
 * Backend base URL (no proxy). In the browser uses same host as the page with port 8080,
 * so hosting on Contabo with port-forwards 3000 (frontend) and 8080 (daemon) works.
 * Override with VITE_API_BASE at build time if needed.
 */
export const API_BASE =
    (import.meta as any).env?.VITE_API_BASE ||
    (typeof window !== 'undefined'
        ? `${window.location.protocol}//${window.location.hostname}:${BACKEND_PORT}`
        : `http://localhost:${BACKEND_PORT}`);

/** WebSocket URL for backend (same host as API_BASE, ws scheme). */
export function getBackendWsUrl(path: string): string {
    const base = API_BASE.replace(/^http/, 'ws');
    return path.startsWith('/') ? base + path : base + '/' + path;
}

const ROUTING_API_BASE = (import.meta as any).env?.VITE_ROUTING_API || API_BASE;
const SCALING_API_BASE = (import.meta as any).env?.VITE_SCALING_API_BASE || API_BASE;

type ApplyResponse = {
    message: string;
    applied?: boolean;
    target_backend?: string;
    ttl_seconds?: number;
    details?: string[];
    metric_average?: number;
    metric?: string;
    violation?: boolean;
    stdout?: string;
    stderr?: string;
    helper?: string;
    rule?: string;
    exitCode?: number;
    signal?: string;
};

// Transform unified metrics to expected format
export function transformUnifiedMetrics(data: UnifiedMetricsResponse): MetricsResponse {
    const node = data.node || {};
    const pods = data.pods || {};
    
    // Extract DNS metrics
    const dnsNode = node.dns_latency || {};
    const dnsPods: Record<string, any> = {};
    Object.entries(pods).forEach(([podKey, podMetrics]) => {
        if (podMetrics.dns_latency) {
            const dns = podMetrics.dns_latency;
            dnsPods[podKey] = {
                total_events: dns.total_events || 0,
                avg_latency_us: (dns.avg_latency_ns || 0) / 1000,
                last_latency_us: (dns.last_latency_ns || 0) / 1000,
                max_latency_us: (dns.max_latency_ns || 0) / 1000,
                min_latency_us: (dns.min_latency_ns || 0) / 1000,
            };
        }
    });
    
    // Extract RTT metrics
    const rttNode = node.rtt || {};
    const rttPods: Record<string, any> = {};
    Object.entries(pods).forEach(([podKey, podMetrics]) => {
        if (podMetrics.rtt) {
            const rtt = podMetrics.rtt;
            rttPods[podKey] = {
                total_events: rtt.total_events || 0,
                avg_latency_us: (rtt.avg_rtt_ns || 0) / 1000,
                last_latency_us: (rtt.last_rtt_ns || 0) / 1000,
                max_latency_us: (rtt.max_rtt_ns || 0) / 1000,
                min_latency_us: (rtt.min_rtt_ns || 0) / 1000,
            };
        }
    });
    
    return {
        timestamp: data.timestamp,
        node_name: data.node_name,
        node_ip: data.node_ip,
        dns: {
            total_events: dnsNode.total_events || 0,
            avg_latency_us: (dnsNode.avg_latency_ns || 0) / 1000,
            last_latency_us: (dnsNode.last_latency_ns || 0) / 1000,
            max_latency_us: (dnsNode.max_latency_ns || 0) / 1000,
            min_latency_us: (dnsNode.min_latency_ns || 0) / 1000,
            pods: dnsPods,
        },
        rtt: {
            total_events: rttNode.total_events || 0,
            avg_rtt_us: (rttNode.avg_rtt_ns || 0) / 1000,
            last_rtt_us: (rttNode.last_rtt_ns || 0) / 1000,
            max_rtt_us: (rttNode.max_rtt_ns || 0) / 1000,
            min_rtt_us: (rttNode.min_rtt_ns || 0) / 1000,
            pods: rttPods,
        },
        tcp: {
            total_events: (node.tcp_metrics as any)?.total_events || 0,
            avg_srtt_us: (node.tcp_metrics as any)?.avg_srtt_us || 0,
            last_srtt_us: (node.tcp_metrics as any)?.last_srtt_us || 0,
            last_min_rtt_us: (node.tcp_metrics as any)?.last_min_rtt_us || 0,
            retransmissions: (node.tcp_metrics as any)?.retransmissions || 0,
            packet_loss: (node.tcp_metrics as any)?.packet_loss || 0,
            bad_handshakes: (node.tcp_metrics as any)?.bad_handshakes || 0,
            last_cwnd: (node.tcp_metrics as any)?.last_cwnd || 0,
            recent_events: (node.tcp_metrics as any)?.recent_events || [], // Include recent events for timeline
            pods: (() => {
                const tcpPods: Record<string, any> = {};
                Object.entries(pods).forEach(([podKey, podMetrics]) => {
                    if (podMetrics.tcp_metrics) {
                        const tcp = podMetrics.tcp_metrics;
                        tcpPods[podKey] = {
                            total_events: tcp.total_events || 0,
                            avg_srtt_us: tcp.avg_srtt_us || 0,
                            last_srtt_us: tcp.last_srtt_us || 0,
                            last_min_rtt_us: tcp.last_min_rtt_us || 0,
                            retransmissions: tcp.retransmissions || 0,
                            packet_loss: tcp.packet_loss || 0,
                            bad_handshakes: tcp.bad_handshakes || 0,
                            last_cwnd: tcp.last_cwnd || 0,
                            recent_events: tcp.recent_events || [], // Include pod-level recent events
                        };
                    }
                });
                return tcpPods;
            })(),
        },
        // Include new metrics
        node_system: node.node_system || undefined,
        packet_distribution: node.packet_distribution || undefined,
        service_health: node.service_health || undefined,
        nat_metadata: node.nat_metadata || undefined,
        // Include raw pods data for topology
        pods: data.pods,
        // Include container-level metrics
        containers: data.containers || {},
    };
}

export const api = {
    async getMetrics(): Promise<MetricsResponse> {
        const response = await fetch(`${API_BASE}/api/metrics`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch metrics: ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        // Transform unified metrics format to expected format
        return transformUnifiedMetrics(data);
    },
    
    async getUnifiedMetrics(): Promise<UnifiedMetricsResponse> {
        const response = await fetch(`${API_BASE}/api/metrics`);
        if (!response.ok) throw new Error('Failed to fetch unified metrics');
        return response.json();
    },

    async getServiceAWhoami(): Promise<string> {
        const response = await fetch(`${ROUTING_API_BASE}/api/probe/service-a`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
        });
        if (!response.ok) {
            const text = await response.text();
            throw new Error(`Failed to fetch service-a whoami: ${response.status} ${response.statusText} - ${text}`);
        }
        return response.text();
    },

    async probeService(service: string, namespace?: string, port?: number | string, path?: string): Promise<string> {
        const params = new URLSearchParams();
        if (namespace) params.set('namespace', namespace);
        if (port) params.set('port', String(port));
        if (path) params.set('path', path);
        const query = params.toString();
        const response = await fetch(
            `${ROUTING_API_BASE}/api/probe/${encodeURIComponent(service)}${query ? `?${query}` : ''}`,
            {
                method: 'GET',
                headers: {
                    'Content-Type': 'application/json',
                },
            },
        );
        if (!response.ok) {
            const text = await response.text();
            throw new Error(`Failed to probe ${service}: ${response.status} ${response.statusText} - ${text}`);
        }
        return response.text();
    },

    async getClusterTopology(): Promise<ClusterTopology> {
        const response = await fetch(`${API_BASE}/api/cluster/topology`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch cluster topology: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getServices(): Promise<Service[]> {
        const response = await fetch(`${API_BASE}/api/cluster/services`);
        if (!response.ok) throw new Error('Failed to fetch services');
        const data = await response.json();
        return data.services || [];
    },

    // Disk I/O endpoints
    async getDiskIOMetrics() {
        const response = await fetch(`${API_BASE}/api/disk/metrics`);
        if (!response.ok) throw new Error('Failed to fetch disk I/O metrics');
        return response.json();
    },

    async getDiskIOPods() {
        const response = await fetch(`${API_BASE}/api/disk/pods`);
        if (!response.ok) throw new Error('Failed to fetch disk I/O pod metrics');
        return response.json();
    },

    async getDiskIOContainers() {
        const response = await fetch(`${API_BASE}/api/disk/containers`);
        if (!response.ok) throw new Error('Failed to fetch disk I/O container metrics');
        return response.json();
    },

    async getPodDNSMetrics() {
        const response = await fetch(`${API_BASE}/api/dns/pods`);
        if (!response.ok) throw new Error('Failed to fetch pod DNS metrics');
        return response.json();
    },

    async getConnectionTopology(filter: 'established' | 'pod-to-pod' | 'all' = 'established'): Promise<ConnectionTopologyResponse> {
        const response = await fetch(`${API_BASE}/api/connections/topology?filter=${filter}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch connection topology: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },
    
    /** eBPF DNAT redirect table on the daemon the UI is talking to. 503 when the map is not loaded. */
    async getDNATEntries(): Promise<DNATDumpResponse> {
        const response = await fetch(`${API_BASE}/api/dnat/entries`, { cache: 'no-cache' });
        if (!response.ok) {
            throw new Error(`Failed to fetch DNAT entries: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getPodLogs(namespace: string, podName: string, lines = 100): Promise<{ success: boolean; logs?: string; error?: string }> {
        const params = new URLSearchParams({ namespace, pod: podName, lines: String(lines) });
        const response = await fetch(`${API_BASE}/api/pod/logs?${params.toString()}`, { cache: 'no-cache' });
        if (!response.ok) {
            throw new Error(`Failed to fetch pod logs: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getPodConnections(namespace: string, podName: string): Promise<any> {
        const response = await fetch(`${API_BASE}/api/connections/pod?namespace=${namespace}&pod=${podName}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch pod connections: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getSchedLatencyMetrics(limit: number = 50): Promise<any> {
        const response = await fetch(`${API_BASE}/api/sched/metrics?limit=${limit}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch scheduling latency metrics: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getSchedLatencyPods(): Promise<any> {
        const response = await fetch(`${API_BASE}/api/sched/pods`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch pod scheduling latency metrics: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getSchedLatencyRecords(limit: number = 100): Promise<any> {
        const response = await fetch(`${API_BASE}/api/sched/records?limit=${limit}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch scheduling latency records: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getSchedLatencyContainers(): Promise<any> {
        const response = await fetch(`${API_BASE}/api/sched/containers`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch container scheduling latency metrics: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getScalingRules(node?: string): Promise<ScalingRule[]> {
        const query = node ? `?node=${encodeURIComponent(node)}` : '';
        const response = await fetch(`${SCALING_API_BASE}/api/scaling/rules${query}`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch scaling rules: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

   //Routing-Component 2
   async createRedirectionEvent(payload: RedirectionEventPayload): Promise<RedirectionEvent> {
       const response = await fetch(`${ROUTING_API_BASE}/api/redirections`, {
           method: 'POST',
           headers: {
               'Content-Type': 'application/json',
           },
           body: JSON.stringify(payload),
       });


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to create redirection event: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async getPolicies(): Promise<any[]> {
       const response = await fetch(`${ROUTING_API_BASE}/api/policies`, {
           method: 'GET',
           headers: {
               'Content-Type': 'application/json',
           },
       });


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to fetch policies: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async createPolicy(policy: any): Promise<any> {
       const response = await fetch(`${ROUTING_API_BASE}/api/policies`, {
           method: 'POST',
           headers: {
               'Content-Type': 'application/json',
           },
           body: JSON.stringify(policy),
       });


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to create policy: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async updatePolicy(policyName: string, policy: any): Promise<any> {
       const response = await fetch(`${ROUTING_API_BASE}/api/policies/${encodeURIComponent(policyName)}`, {
           method: 'PUT',
           headers: {
               'Content-Type': 'application/json',
           },
           body: JSON.stringify(policy),
       });


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to update policy: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async deletePolicy(policyName: string): Promise<void> {
       const response = await fetch(`${ROUTING_API_BASE}/api/policies/${encodeURIComponent(policyName)}`, {
           method: 'DELETE',
           headers: {
               'Content-Type': 'application/json',
           },
       });


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to delete policy: ${response.status} ${response.statusText} - ${text}`);
       }
   },


   async upsertPolicyRule(policyName: string, rule: any): Promise<any> {
       const response = await fetch(
           `${ROUTING_API_BASE}/api/policies/${encodeURIComponent(policyName)}/rule`,
           {
               method: 'POST',
               headers: {
                   'Content-Type': 'application/json',
               },
               body: JSON.stringify(rule),
           }
       );


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to upsert rule: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async applyPolicy(policyName: string): Promise<ApplyResponse> {
       const response = await fetch(
           `${ROUTING_API_BASE}/api/policies/${encodeURIComponent(policyName)}/evaluate`,
           {
               method: 'POST',
               headers: {
                   'Content-Type': 'application/json',
               },
           }
       );


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to apply policy: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async applyRuleByPolicy(policyName: string): Promise<ApplyResponse> {
       const response = await fetch(
           `${ROUTING_API_BASE}/api/rules/by-policy/${encodeURIComponent(policyName)}/apply`,
           {
               method: 'POST',
               headers: {
                   'Content-Type': 'application/json',
               },
           }
       );


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to apply policy: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async getRuleByPolicy(policyName: string): Promise<{ id: string }> {
       const response = await fetch(`${ROUTING_API_BASE}/api/rules/by-policy/${encodeURIComponent(policyName)}`, {
           method: 'GET',
           headers: {
               'Content-Type': 'application/json',
           },
       });


       if (!response.ok) {
           throw new Error(`Failed to fetch rule: ${response.status} ${response.statusText}`);
       }


       return response.json();
   },


   async deleteRule(id: string): Promise<void> {
       const response = await fetch(`${ROUTING_API_BASE}/api/rules/${encodeURIComponent(id)}`, {
           method: 'DELETE',
           headers: {
               'Content-Type': 'application/json',
           },
       });


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to delete rule: ${response.status} ${response.statusText} - ${text}`);
       }
   },


   async createRule(rule: any): Promise<any> {
       const response = await fetch(`${ROUTING_API_BASE}/api/rules`, {
           method: 'POST',
           headers: {
               'Content-Type': 'application/json',
           },
           body: JSON.stringify(rule),
       });


       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to create rule: ${response.status} ${response.statusText} - ${text}`);
       }


       return response.json();
   },


   async getRedirectionEvents(policyName?: string): Promise<RedirectionEvent[]> {
       const query = policyName ? `?policy_name=${encodeURIComponent(policyName)}` : '';
       const response = await fetch(`${ROUTING_API_BASE}/api/redirections${query}`, {
           method: 'GET',
           headers: {
               'Content-Type': 'application/json',
           },
       });


       if (!response.ok) {
           throw new Error(`Failed to fetch redirection events: ${response.status} ${response.statusText}`);
       }


       return response.json();
   },


   async getRoutingIdentity(): Promise<string> {
       const response = await fetch(`${ROUTING_API_BASE}/whoami`);
       if (!response.ok) {
           throw new Error(`Failed to fetch routing service identity: ${response.status} ${response.statusText}`);
       }
       return response.text();
   },


   async getClusterSummary(): Promise<any> {
       const response = await fetch(`${ROUTING_API_BASE}/api/cluster/summary`, {
           method: 'GET',
           headers: { 'Content-Type': 'application/json' },
           cache: 'no-store',
       });
       if (!response.ok) {
           const text = await response.text();
           throw new Error(`Failed to fetch cluster summary: ${response.status} ${response.statusText} - ${text}`);
       }
       return response.json();
   },

    async getNamespaces(node?: string): Promise<string[]> {
        const query = node ? `?node=${encodeURIComponent(node)}` : '';
        const response = await fetch(`${SCALING_API_BASE}/api/scaling/namespaces${query}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch namespaces: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getScalingPods(namespace: string, deployment: string): Promise<ScalingPlacementResponse> {
        const query = `?namespace=${encodeURIComponent(namespace)}&deployment=${encodeURIComponent(deployment)}`;
        const response = await fetch(`${SCALING_API_BASE}/api/scaling/pods${query}`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch scaling pods: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    // Node Communication APIs (Component 4)
    async getCommStats(): Promise<CommStats> {
        const response = await fetch(`${API_BASE}/api/comm/stats`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch communication stats: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },


    async createScalingRule(rule: Partial<ScalingRule>): Promise<ScalingRule> {
        const response = await fetch(`${SCALING_API_BASE}/api/scaling/rules`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(rule),
        });
        if (!response.ok) {
            throw new Error(`Failed to create scaling rule: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async updateScalingRule(id: string, rule: Partial<ScalingRule>): Promise<ScalingRule> {
        const response = await fetch(`${SCALING_API_BASE}/api/scaling/rules/${id}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(rule),
        });
        if (!response.ok) {
            throw new Error(`Failed to update scaling rule: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async deleteScalingRule(id: string): Promise<void> {
        const response = await fetch(`${SCALING_API_BASE}/api/scaling/rules/${id}`, {
            method: 'DELETE',
            headers: {
                'Content-Type': 'application/json',
            },
        });
        if (!response.ok) {
            throw new Error(`Failed to delete scaling rule: ${response.status} ${response.statusText}`);
        }
    },

    async getDeployments(namespace?: string, node?: string): Promise<DeploymentInfo[]> {
        const params = new URLSearchParams();
        if (namespace) params.set('namespace', namespace);
        if (node) params.set('node', node);
        const query = params.toString() ? `?${params.toString()}` : '';
        const response = await fetch(`${SCALING_API_BASE}/api/scaling/deployments${query}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch deployments: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getLatestMetrics(node?: string): Promise<LatestMetric[]> {
        const query = node ? `?node=${encodeURIComponent(node)}` : '';
        const response = await fetch(`${API_BASE}/api/scaling/metrics/latest${query}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch latest metrics: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async sendBroadcast(message: any): Promise<void> {
        const response = await fetch(`${API_BASE}/api/comm/broadcast`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(message),
        });
        if (!response.ok) throw new Error('Failed to send broadcast');
    },

    async sendUnicast(target: string, message: any): Promise<void> {
        const response = await fetch(`${API_BASE}/api/comm/unicast`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...message, targets: [target] }),
        });
        if (!response.ok) throw new Error('Failed to send unicast');
    },

    async sendMulticast(targets: string[], message: any): Promise<void> {
        const response = await fetch(`${API_BASE}/api/comm/multicast`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...message, targets }),
        });
        if (!response.ok) throw new Error('Failed to send multicast');
    },

    async getCommLogs(scope: 'local' | 'cluster' = 'local', limit = 50): Promise<CommLogEntry[]> {
        const params = new URLSearchParams({ scope, limit: `${limit}` });
        const response = await fetch(`${API_BASE}/api/comm/logs?${params.toString()}`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
            },
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch communication logs: ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        return Array.isArray(data?.logs) ? (data.logs as CommLogEntry[]) : [];
    },

    async podAction(action: 'restart' | 'scale' | 'isolate' | 'health', namespace: string, podName: string, replicas?: number): Promise<{ success: boolean; message: string; error?: string; data?: unknown }> {
        const body: Record<string, unknown> = { action, namespace, pod_name: podName };
        if (replicas !== undefined) {
            body.replicas = replicas;
        }
        const response = await fetch(`${API_BASE}/api/pod/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!response.ok) {
            throw new Error(`Pod action failed: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async getExtensions(): Promise<{ extensions: ExtensionInfo[] }> {
        try {
            const response = await fetch(`${API_BASE}/api/extensions`);
            if (!response.ok) return { extensions: [] };
            return response.json();
        } catch {
            return { extensions: [] };
        }
    },

    async getExtensionConfig(name: string): Promise<Record<string, unknown>> {
        const response = await fetch(
            `${API_BASE}/api/extensions/${encodeURIComponent(name)}/config`,
            {
                method: 'GET',
                headers: { 'Content-Type': 'application/json' },
                cache: 'no-cache',
            },
        );
        if (!response.ok) {
            if (response.status === 404) return {};
            throw new Error(`Failed to load extension config: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    async setExtensionConfig(name: string, config: Record<string, unknown>): Promise<void> {
        const response = await fetch(
            `${API_BASE}/api/extensions/${encodeURIComponent(name)}/config`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(config),
            },
        );
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            throw new Error(
                `Failed to save extension config: ${response.status} ${response.statusText}${text ? ` - ${text}` : ''}`,
            );
        }
    },

    async triggerNotificationExtension(): Promise<void> {
        const response = await fetch(`${API_BASE}/api/extensions/notification/trigger`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
        });
        if (!response.ok) {
            throw new Error(`Failed to trigger notification: ${response.status} ${response.statusText}`);
        }
    },
}

export type ExtensionInput = {
    key: string;
    label: string;
    type: string;
    required?: boolean;
    default?: unknown;
    options?: { value: string; label: string }[];
};

export type ExtensionInfo = {
    name: string;
    label?: string;
    description?: string;
    inputs?: ExtensionInput[];
    summary_keys?: string[];
};

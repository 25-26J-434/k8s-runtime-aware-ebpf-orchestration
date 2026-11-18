export interface ClusterPod {
  name: string;
  namespace: string;
  ip: string;
  /** Not sent by /api/cluster/topology; filled from the owning node where needed. */
  node?: string;
  status: string;
  service?: string;
  labels?: Record<string, string>;
}

export interface ClusterNode {
  name: string;
  status: string;
  ip?: string;
  role?: string;
  kernel_version?: string;
  os_image?: string;
  pods: ClusterPod[];
}

/** /api/cluster/services: each service with the pods its selector matches. */
export interface ClusterService {
  name: string;
  namespace: string;
  cluster_ip: string;
  type: string;
  pods?: ClusterPod[];
}

/** One TCP flow from the daemon's eBPF connection tracker (/api/connections/topology). */
export interface TrackedConnection {
  source_ip: string;
  source_port: number;
  /** namespace/pod as the daemon resolved it; empty when unknown. Unreliable for host-network IPs. */
  source_pod: string;
  dest_ip: string;
  dest_port: number;
  dest_pod: string;
  state: string;
  last_srtt_us: number;
  last_min_rtt_us: number;
  cwnd: number;
  event_count: number;
  first_seen: string;
  last_seen: string;
  is_established: boolean;
}

export interface ConnectionTopology {
  timestamp: string;
  connections: TrackedConnection[] | null;
  stats?: Record<string, number>;
}

/** An eBPF DNAT redirect installed by the routing component (/api/dnat/entries). */
export interface DnatEntry {
  service_ip: string;
  service_port: number;
  target_ip: string;
  target_port: number;
}

export interface DnatTable {
  node: string;
  entries: DnatEntry[] | null;
}

export interface ClusterTopology {
  cluster?: string;
  nodes: ClusterNode[];
}

export interface DeploymentInfo {
  namespace: string;
  name: string;
  replicas: number;
  availableReplicas?: number;
}

export type ScalingMetric =
  | "dns_latency"
  | "rtt"
  | "tcp_retrans"
  | "disk_read_latency"
  | "disk_write_latency";

export interface LatestMetric {
  namespace: string;
  deployment: string;
  metric: ScalingMetric;
  value: number;
  timestamp?: string;
}

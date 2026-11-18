// API Response Types
export interface DNSMetricValue {
    total_events: number;
    total_latency_ns: number;
    avg_latency_ns: number;
    min_latency_ns: number;
    max_latency_ns: number;
    last_latency_ns: number;
}

export interface RTTMetricValue {
    total_events: number;
    total_rtt_ns: number;
    avg_rtt_ns: number;
    min_rtt_ns: number;
    max_rtt_ns: number;
    last_rtt_ns: number;
}

export interface PodMetric {
    type: string;
    timestamp: string;
    namespace: string;
    pod_name: string;
    pod_ip?: string;
    node_name?: string;
    value: DNSMetricValue | RTTMetricValue;
}

export interface UnifiedMetricsResponse {
    timestamp: string;
    node_name?: string;
    node_ip?: string;
    node?: Record<string, any>;
    pods?: Record<string, Record<string, any>>;
    containers?: Record<string, Record<string, any>>; // Container-level metrics
}

export interface TCPEvent {
    timestamp: string;
    pod_key: string;
    pod_name: string;
    namespace: string;
    source_ip: string;
    dest_ip: string;
    source_port: number;
    dest_port: number;
    event_type: 'retransmission' | 'packet_loss';
    srtt_us: number;
    min_rtt_us: number;
    cwnd: number;
    retrans_count: number;
}

export interface TCPMetrics {
    total_events: number;
    avg_srtt_us: number;
    last_srtt_us: number;
    last_min_rtt_us: number;
    retransmissions: number;
    packet_loss: number;
    bad_handshakes: number;
    last_cwnd: number;
    recent_events?: TCPEvent[];
    pods?: Record<string, TCPPodMetrics>;
}

export interface TCPPodMetrics {
    total_events: number;
    avg_srtt_us: number;
    last_srtt_us: number;
    last_min_rtt_us: number;
    retransmissions: number;
    packet_loss: number;
    bad_handshakes: number;
    last_cwnd: number;
    recent_events?: TCPEvent[];
}

export interface DiskIOMetrics {
    total_reads: number;
    avg_read_latency_ns: number;
    max_read_latency_ns: number;
    total_read_bytes: number;
    total_writes: number;
    avg_write_latency_ns: number;
    max_write_latency_ns: number;
    total_write_bytes: number;
    total_opens: number;
    total_closes: number;
    current_queue_depth: number;
    max_queue_depth: number;
    avg_queue_depth: number;
    total_io_operations: number;
    total_io_bytes: number;
    avg_io_latency_ns: number;
}

export interface NodeSystemMetrics {
    cpu_usage_percent: number;
    memory_total_mb: number;
    memory_used_mb: number;
    memory_free_mb: number;
    memory_usage_percent: number;
    load_avg_1min: number;
    load_avg_5min: number;
    load_avg_15min: number;
    disk_io?: DiskIOMetrics;
}

export interface PacketDistributionMetrics {
    total_packets: number;
    packets_by_pod: Record<string, number>;
    packets_by_protocol: Record<string, number>;
    bytes_by_pod: Record<string, number>;
}

export interface ServiceHealthMetrics {
    total_services: number;
    healthy_services: number;
    unhealthy_services: number;
    service_details: Record<string, ServiceHealth>;
}

export interface ServiceHealth {
    name: string;
    namespace: string;
    cluster_ip: string;
    type: string;
    status: 'healthy' | 'degraded' | 'unhealthy';
    total_endpoints: number;
    ready_endpoints: number;
    endpoint_health: Record<string, EndpointHealth>;
    last_check: string;
}

export interface EndpointHealth {
    pod_name: string;
    pod_ip: string;
    status: 'ready' | 'not_ready';
    http_check: boolean;
    latency_ms: number;
    last_check: string;
}

export interface NATMetadataMetrics {
    total_connections: number;
    active_connections: number;
    connections_by_pod: Record<string, number>;
    snat_translations: number;
    dnat_translations: number;
    translation_errors: number;
}

export interface PodMetrics {
    dns_latency?: {
        total_events: number;
        avg_latency_us: number;
        last_latency_us: number;
        max_latency_us: number;
        min_latency_us: number;
    };
    tcp_metrics?: TCPPodMetrics;
    rtt?: {
        total_events: number;
        avg_rtt_us: number;
        last_rtt_us: number;
        max_rtt_us: number;
        min_rtt_us: number;
    };
    disk_io?: DiskIOMetrics;
    sched_latency?: Record<string, any>;
}

export interface ContainerDNSMetrics {
    container_name: string;
    container_id: string;
    pod_name: string;
    namespace: string;
    total_events: number;
    total_latency_ns: number;
    avg_latency_ns: number;
    avg_latency_us: number;
    min_latency_ns: number;
    max_latency_ns: number;
    last_latency_ns: number;
}

export interface ContainerTCPMetrics {
    container_name: string;
    container_id: string;
    pod_name: string;
    namespace: string;
    total_events: number;
    smoothed_rtt_us: number;
    avg_srtt_us: number;
    min_rtt_us: number;
    retransmissions: number;
    packet_loss: number;
    bad_handshakes: number;
    last_srtt_us: number;
    last_min_rtt_us: number;
    last_cwnd: number;
    recent_events?: TCPEvent[];
}

export interface ContainerMetrics {
    dns_latency?: ContainerDNSMetrics;
    tcp_metrics?: ContainerTCPMetrics;
}

export interface MetricsResponse {
    timestamp: string;
    node_name?: string;
    node_ip?: string;
    dns: {
        total_events: number;
        avg_latency_us: number;
        last_latency_us: number;
        max_latency_us: number;
        min_latency_us: number;
        pods?: Record<string, PodStats>;
    };
    rtt: {
        total_events: number;
        avg_rtt_us: number;
        last_rtt_us: number;
        max_rtt_us: number;
        min_rtt_us: number;
        pods?: Record<string, PodStats>;
    };
    tcp?: TCPMetrics;
    node_system?: NodeSystemMetrics;
    packet_distribution?: PacketDistributionMetrics;
    service_health?: ServiceHealthMetrics;
    nat_metadata?: NATMetadataMetrics;
    sched_latency?: any; // Scheduling latency metrics
    pods?: Record<string, PodMetrics>;
    containers?: Record<string, ContainerMetrics>; // Container-level metrics
}

export interface PodDNSStats {
    total_events: number;
    avg_latency_us: number;
    last_latency_us: number;
    max_latency_us: number;
    min_latency_us: number;
}

export interface PodStats {
    total_events: number;
    avg_latency_us: number;
    last_latency_us: number;
    max_latency_us: number;
    min_latency_us: number;
}

export interface Node {
    name: string;
    ip?: string;
    status: string;
    role?: string;
    kernel_version?: string;
    os_image?: string;
    pods: Pod[];
}

export interface Pod {
    name: string;
    namespace: string;
    ip: string;
    node?: string;
    status: string;
    service?: string;
    labels?: Record<string, string>;
}

export interface ClusterTopology {
    nodes: Node[];
    /** Always empty from /api/cluster/topology; services come from /api/cluster/services. */
    services?: Service[];
}

export interface Service {
    name: string;
    namespace: string;
    type: string;
    cluster_ip: string;
    ports?: string[];
    /** Backend pods matched by the service selector. */
    pods?: Pod[];
}

/** One TCP flow observed by the daemon's eBPF connection tracker. */
export interface TrackedConnection {
    source_ip: string;
    source_port: number;
    /** namespace/pod-name, empty when the IP is not a pod on this node. */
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

export interface ConnectionTopologyResponse {
    timestamp: string;
    connections: TrackedConnection[];
    stats: Record<string, number>;
}

/** An eBPF DNAT redirect installed by the routing component. */
export interface DNATEntry {
    service_ip: string;
    service_port: number;
    target_ip: string;
    target_port: number;
}

export interface DNATDumpResponse {
    node: string;
    entries: DNATEntry[];
}

export interface RedirectRulePayload {
    policy_name: string;
    namespace: string;
    // Canonical fields (returned by the API)
    frontend_service?: string;
    frontend_service_port?: string | number;
    monitor_pod_contains?: string;
    redirect_backend_label?: string;
    redirect_backend_port?: string | number;
    redirect_backend_protocol?: string;
    choose_best_pod?: boolean;
    backend_candidate_label?: string;
    redirect_winner_label?: string;
    // Aliases for user-facing payloads
    source_service?: string;
    source_port?: string | number;
    monitor_selector?: string;
    target_selector?: string;
    target_port?: string | number;
    target_protocol?: string;
    strategy?: 'all' | 'best_pod';
    metric: string;
    violation_threshold: number | string;
    action: string;
    ttl_seconds: number | string;
    notes?: string;
}

export type RedirectionStatus = 'applied' | 'expired' | 'deleted' | 'skipped' | 'observed';

export interface RedirectionEventPayload {
    policy_name: string;
    frontend_service?: string;
    planned_backend_service?: string;
    planned_backend_label?: string;
    planned_backend_port?: string;
    final_backend_service?: string;
    final_backend_label?: string;
    final_backend_port?: string;
    redirect_backend_label?: string;
    redirect_backend_port?: string;
    violation_triggered: boolean;
    accepted_service?: string;
    status?: RedirectionStatus;
    notes?: string;
    occurred_at?: string;
}

export interface RedirectionEvent extends RedirectionEventPayload {
    id?: string;
    createdAt?: string;
    updatedAt?: string;
}

export interface CommStats {
    broadcast: number;
    unicast: number;
    multicast: number;
    received: number;
    total: number;
    last_update: string;
    node: string;
    node_ip: string;
    peer_count: number;
    peers: string[];
}

export type CommDirection = 'SENT' | 'RECEIVED';

export type CommMode = 'BROADCAST' | 'UNICAST' | 'MULTICAST' | 'RECEIVED';

export interface CommLogEntry {
    id: string;
    timestamp: string;
    node: string;
    node_ip: string;
    direction: CommDirection;
    mode: CommMode;
    event: string;
    action?: string;
    source?: string;
    source_ip?: string;
    targets?: string[];
    target_ips?: string[];
    delivered?: string[];
    delivered_ips?: string[];
    failed?: string[];
    failed_ips?: string[];
    result?: string;
    payload?: Record<string, unknown>;
}

import type { PodEntity } from './model';

export interface ThresholdConfig {
    dns_latency_critical: number;
    dns_latency_high: number;
    dns_latency_medium: number;
    tcp_retrans_critical: number;
    tcp_retrans_high: number;
    tcp_retrans_medium: number;
    packet_loss_critical: number;
    packet_loss_high: number;
    packet_loss_medium: number;
    cpu_latency_critical: number;
    cpu_latency_high: number;
}

export const DEFAULT_THRESHOLDS: ThresholdConfig = {
    dns_latency_critical: 10000,
    dns_latency_high: 5000,
    dns_latency_medium: 2000,
    tcp_retrans_critical: 10,
    tcp_retrans_high: 3,
    tcp_retrans_medium: 1,
    packet_loss_critical: 5,
    packet_loss_high: 2,
    packet_loss_medium: 0,
    cpu_latency_critical: 20000,
    cpu_latency_high: 10000,
};

export const THRESHOLD_FIELDS: Array<{ key: keyof ThresholdConfig; label: string; unit: string }> = [
    { key: 'dns_latency_critical', label: 'DNS latency · critical', unit: 'µs' },
    { key: 'dns_latency_high', label: 'DNS latency · high', unit: 'µs' },
    { key: 'dns_latency_medium', label: 'DNS latency · medium', unit: 'µs' },
    { key: 'tcp_retrans_critical', label: 'TCP retransmissions · critical', unit: '' },
    { key: 'tcp_retrans_high', label: 'TCP retransmissions · high', unit: '' },
    { key: 'tcp_retrans_medium', label: 'TCP retransmissions · medium', unit: '' },
    { key: 'packet_loss_critical', label: 'Packet loss · critical', unit: '' },
    { key: 'packet_loss_high', label: 'Packet loss · high', unit: '' },
    { key: 'packet_loss_medium', label: 'Packet loss · medium', unit: '' },
    { key: 'cpu_latency_critical', label: 'CPU run-queue latency · critical', unit: 'µs' },
    { key: 'cpu_latency_high', label: 'CPU run-queue latency · high', unit: 'µs' },
];

const STORAGE_KEY = 'migrationThresholds';

export function loadThresholds(): ThresholdConfig {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return DEFAULT_THRESHOLDS;
        const parsed = JSON.parse(raw);
        return { ...DEFAULT_THRESHOLDS, ...parsed };
    } catch {
        return DEFAULT_THRESHOLDS;
    }
}

export function saveThresholds(config: ThresholdConfig) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
        // Storage can be unavailable in private windows; the in-memory copy still applies.
    }
}

export type Severity = 'high' | 'medium' | 'low';

export interface Recommendation {
    podId: string;
    pod: string;
    namespace: string;
    node: string;
    severity: Severity;
    issues: string[];
    action: string;
    explanation: string;
    metrics: { dnsUs: number; retransmissions: number; packetLoss: number; cpuUs: number };
}

const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 };

function worse(a: Severity, b: Severity): Severity {
    return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

/** Rule-based advice from per-pod eBPF metrics, against user-tunable thresholds. */
export function computeRecommendations(pods: Iterable<PodEntity>, t: ThresholdConfig): Recommendation[] {
    const out: Recommendation[] = [];
    for (const pod of pods) {
        const m = pod.metrics;
        if (!m) continue;
        const issues: string[] = [];
        let severity: Severity = 'low';
        let action = '';
        let explanation = '';

        if (m.dnsAvgUs > t.dns_latency_critical) {
            issues.push('Critical DNS latency');
            severity = 'high';
            action = 'Restart pod';
            explanation = 'DNS resolution is severely degraded. A restart re-establishes resolver connections.';
        } else if (m.dnsAvgUs > t.dns_latency_high) {
            issues.push('High DNS latency');
            severity = 'high';
            action = 'Investigate DNS';
            explanation = 'DNS queries are slow. Check the DNS server or add a local cache.';
        } else if (m.dnsAvgUs > t.dns_latency_medium) {
            issues.push('Elevated DNS latency');
            severity = 'medium';
            action = 'Monitor DNS';
            explanation = 'DNS latency is above the comfortable range. Keep watching it.';
        }

        if (m.retransmissions > t.tcp_retrans_critical) {
            issues.push('Excessive TCP retransmissions');
            severity = 'high';
            action = 'Migrate pod';
            explanation = 'The network path is unreliable. Move the pod to a node with a better path.';
        } else if (m.retransmissions > t.tcp_retrans_high) {
            issues.push('TCP retransmissions');
            severity = worse(severity, 'medium');
            action = action || 'Monitor network';
            explanation = explanation || 'Retransmissions indicate congestion. Check node network metrics.';
        } else if (m.retransmissions > t.tcp_retrans_medium) {
            issues.push('Minor TCP retransmissions');
            action = action || 'Monitor';
            explanation = explanation || 'A few retransmissions are normal; watch for growth.';
        }

        if (m.packetLoss > t.packet_loss_critical) {
            issues.push('Critical packet loss');
            severity = 'high';
            action = 'Urgent: migrate pod';
            explanation = 'Severe packet loss. The network interface may be failing.';
        } else if (m.packetLoss > t.packet_loss_high) {
            issues.push('Packet loss');
            severity = 'high';
            action = action || 'Check network';
            explanation = explanation || 'Packet loss is hurting throughput. Verify interface health.';
        } else if (m.packetLoss > t.packet_loss_medium) {
            issues.push('Minor packet loss');
            severity = worse(severity, 'medium');
            action = action || 'Monitor network';
            explanation = explanation || 'Some packet loss seen. Make sure it does not worsen.';
        }

        if (m.runqueueAvgUs > t.cpu_latency_critical) {
            issues.push('High CPU scheduling latency');
            severity = worse(severity, 'medium');
            action = action || 'Reduce CPU load';
            explanation = explanation || 'The pod is starved for CPU. Raise limits or move to a quieter node.';
        } else if (m.runqueueAvgUs > t.cpu_latency_high) {
            issues.push('Moderate CPU scheduling latency');
            severity = worse(severity, 'medium');
            action = action || 'Monitor CPU';
            explanation = explanation || 'Run-queue latency is elevated. Check node CPU pressure.';
        }

        if (issues.length === 0) continue;
        out.push({
            podId: pod.id,
            pod: pod.name,
            namespace: pod.namespace,
            node: pod.node,
            severity,
            issues,
            action: action || 'Monitor',
            explanation: explanation || 'No immediate action required.',
            metrics: { dnsUs: m.dnsAvgUs, retransmissions: m.retransmissions, packetLoss: m.packetLoss, cpuUs: m.runqueueAvgUs },
        });
    }
    return out.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.pod.localeCompare(b.pod));
}

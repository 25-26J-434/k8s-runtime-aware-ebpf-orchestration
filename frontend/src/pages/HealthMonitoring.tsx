import React, { useState, useEffect } from "react";
import {
  ClusterHealthResponse,
  HealthAlert,
  HealthStats,
  PodHealth,
} from "../types/health";
import { healthService } from "../services/health";
import { metricsConfigService } from "../services/metricsConfig";
import { api } from "../services/api";
import { FiRefreshCw, FiAlertTriangle } from "react-icons/fi";
import { Donut, Panel, Pill, StatTile } from "../components/ui";
import { STATUS, SERIES } from "../components/ui/palette";
import { fmtInt } from "../lib/format";
import "./HealthMonitoring.css";

export const HealthMonitoring: React.FC = () => {
  // Data states
  const [healthData, setHealthData] = useState<ClusterHealthResponse | null>(
    null,
  );
  const [healthStats, setHealthStats] = useState<HealthStats | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [recentAlerts, setRecentAlerts] = useState<HealthAlert[]>([]);

  // Filter states
  const [selectedNode, setSelectedNode] = useState<string>("all");
  const [filterNamespace, setFilterNamespace] = useState<string>("all");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [searchPod, setSearchPod] = useState<string>("");
  const [refreshing, setRefreshing] = useState(false);

  // Pod restart states
  const [confirmPod, setConfirmPod] = useState<{
    pod: PodHealth;
    node: string;
  } | null>(null);
  const [restartLoading, setRestartLoading] = useState<Set<string>>(new Set());
  const [restartResult, setRestartResult] = useState<
    Map<string, { success: boolean; message: string }>
  >(new Map());
  const [downPods, setDownPods] = useState<Set<string>>(new Set());

  // Configuration states
  const [showConfig, setShowConfig] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [metricsConfig, setMetricsConfig] = useState({
    dns_latency_threshold: 20, // ms
    dns_latency_penalty: 20,
    tcp_retrans_threshold: 50,
    tcp_retrans_penalty: 20,
    packet_loss_threshold: 20,
    packet_loss_penalty: 20,
    rtt_threshold: 200, // ms
    rtt_penalty: 20,
    restart_count_threshold: 5,
    restart_count_penalty: 30,
  });

  useEffect(() => {
    // Load metrics config from backend
    const loadConfig = async () => {
      try {
        setConfigLoading(true);
        const config = await metricsConfigService.getConfig();
        setMetricsConfig(config);
        setConfigError(null);
        console.log("[HealthMonitoring] Loaded config from backend:", config);
      } catch (error) {
        console.error(
          "[HealthMonitoring] Failed to load config from backend:",
          error,
        );
        setConfigError("Failed to load configuration from backend");
        // Keep using default values on error
      } finally {
        setConfigLoading(false);
      }
    };

    healthService.onConnect(() => setIsConnected(true));
    healthService.onDisconnect(() => setIsConnected(false));
    healthService.onClusterHealthUpdate((data) => {
      setHealthData(data);
      setHealthStats(healthService.calculateHealthStats(data));
    });
    healthService.onAlert((alert) => {
      setRecentAlerts((prev) => [alert, ...prev.slice(0, 9)]);

      const priorityMap: Record<string, string> = {
        critical: "HIGH",
        warning: "MEDIUM",
        info: "LOW",
      };
      const priority = priorityMap[alert.severity] ?? "LOW";

      api
        .sendBroadcast({
          event: "HEALTH_ALERT",
          payload: {
            message: alert.message,
            priority,
            severity: alert.severity,
            source: alert.source,
            node: alert.node_name,
            ...(alert.pod_name && { pod: alert.pod_name }),
            ...(alert.namespace && { namespace: alert.namespace }),
          },
          action: "NONE",
        })
        .catch(() => {});
    });

    loadConfig();
    healthService.connect();
    handleRefreshData();

    return () => healthService.disconnect();
  }, []);

  const handleRefreshData = async () => {
    setRefreshing(true);
    try {
      const data = await healthService.getClusterHealth();
      setHealthData(data);
      setHealthStats(healthService.calculateHealthStats(data));
      if (data.alerts) {
        setRecentAlerts(data.alerts.slice(0, 10));
      }
    } catch (error) {
      console.error("Failed to fetch health data:", error);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveConfig = async () => {
    try {
      setConfigError(null);
      await metricsConfigService.updateConfig(metricsConfig);
      console.log(
        "[HealthMonitoring] Configuration saved to backend:",
        metricsConfig,
      );
      alert("Configuration saved successfully!");
      setShowConfig(false);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      console.error("[HealthMonitoring] Failed to save config:", errorMsg);
      setConfigError(`Failed to save configuration: ${errorMsg}`);
      alert(`Error: ${errorMsg}`);
    }
  };

  const executeRestart = async () => {
    if (!confirmPod) return;
    const { pod } = confirmPod;
    const key = `${pod.namespace}/${pod.name}`;
    setConfirmPod(null);
    setRestartLoading((prev) => new Set(prev).add(key));
    // Immediately mark pod as DOWN so the UI updates before API responds
    setDownPods((prev) => new Set(prev).add(key));
    // Add a live alert so the lecturer sees it in the alerts panel
    setRecentAlerts((prev) => [
      {
        severity: "critical" as const,
        source: "pod" as const,
        node_name: pod.node ?? "",
        pod_name: pod.name,
        namespace: pod.namespace,
        message: `Pod ${pod.name} (${pod.namespace}) is DOWN — restarting now`,
        timestamp: new Date().toISOString(),
      },
      ...prev.slice(0, 9),
    ]);
    try {
      const result = await api.podAction("restart", pod.namespace, pod.name);
      // Broadcast to federation nodes that this pod is down
      api
        .sendBroadcast({
          event: "HEALTH_ALERT",
          payload: {
            message: `⚠️ Pod ${pod.name} (ns: ${pod.namespace}) is DOWN — Kubernetes is restarting it`,
            priority: "HIGH",
          },
          action: "NONE",
        })
        .catch(() => {});
      setRestartResult((prev) =>
        new Map(prev).set(key, {
          success: result.success,
          message: result.message,
        }),
      );
      setTimeout(() => {
        setRestartResult((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
      }, 8000);
      // Auto-poll every 3 s for 15 s so the live recovery is visible
      let polls = 0;
      const poll = setInterval(() => {
        polls++;
        handleRefreshData();
        if (polls >= 5) {
          clearInterval(poll);
          setDownPods((prev) => {
            const next = new Set(prev);
            next.delete(key);
            return next;
          });
        }
      }, 3000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Action failed";
      setRestartResult((prev) =>
        new Map(prev).set(key, { success: false, message: msg }),
      );
      setDownPods((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    } finally {
      setRestartLoading((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  // Get all pods across all nodes
  const getAllPods = (): { pod: PodHealth; node: string }[] => {
    if (!healthData) return [];
    const allPods: { pod: PodHealth; node: string }[] = [];
    Object.entries(healthData.nodes).forEach(([nodeName, nodeData]) => {
      (nodeData.pods || []).forEach((pod) => {
        allPods.push({ pod, node: nodeName });
      });
    });
    return allPods;
  };

  // Filter pods based on search and filters
  const getFilteredPods = (): { pod: PodHealth; node: string }[] => {
    let pods = getAllPods();

    // Filter by selected node
    if (selectedNode !== "all") {
      pods = pods.filter((p) => p.node === selectedNode);
    }

    if (filterNamespace !== "all") {
      pods = pods.filter((p) => p.pod.namespace === filterNamespace);
    }

    if (filterStatus !== "all") {
      pods = pods.filter((p) => {
        if (filterStatus === "healthy") return p.pod.healthy === true;
        if (filterStatus === "unhealthy") return p.pod.healthy === false;
        if (filterStatus === "ready") return p.pod.ready;
        if (filterStatus === "not-ready") return !p.pod.ready;
        return true;
      });
    }

    if (searchPod) {
      const search = searchPod.toLowerCase();
      pods = pods.filter((p) => p.pod.name.toLowerCase().includes(search));
    }

    return pods;
  };

  const getNamespaces = (): string[] => {
    const namespaces = new Set<string>();
    getAllPods().forEach((p) => namespaces.add(p.pod.namespace));
    return Array.from(namespaces).sort();
  };

  const getNodes = (): string[] => {
    if (!healthData) return [];
    return Object.keys(healthData.nodes).sort();
  };

  const filteredPods = getFilteredPods();
  const namespaces = getNamespaces();
  const nodes = getNodes();

  // Render config modal
  const renderConfigModal = () => {
    if (!showConfig) return null;

    return (
      <div className="modal-overlay" onClick={() => setShowConfig(false)}>
        <div className="modal-content" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h2>Metrics Thresholds Configuration</h2>
            <button
              className="modal-close"
              onClick={() => setShowConfig(false)}
            >
              ✕
            </button>
          </div>

          <div className="config-grid">
            {/* DNS Latency */}
            <div className="config-section">
              <h3>DNS Latency</h3>
              <div className="config-item">
                <label>Threshold (ms):</label>
                <input
                  type="number"
                  value={metricsConfig.dns_latency_threshold}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      dns_latency_threshold: Number(e.target.value),
                    })
                  }
                />
              </div>
              <div className="config-item">
                <label>Score Penalty:</label>
                <input
                  type="number"
                  value={metricsConfig.dns_latency_penalty}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      dns_latency_penalty: Number(e.target.value),
                    })
                  }
                />
              </div>
            </div>

            {/* TCP Retransmissions */}
            <div className="config-section">
              <h3>TCP Retransmissions</h3>
              <div className="config-item">
                <label>Threshold:</label>
                <input
                  type="number"
                  value={metricsConfig.tcp_retrans_threshold}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      tcp_retrans_threshold: Number(e.target.value),
                    })
                  }
                />
              </div>
              <div className="config-item">
                <label>Score Penalty:</label>
                <input
                  type="number"
                  value={metricsConfig.tcp_retrans_penalty}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      tcp_retrans_penalty: Number(e.target.value),
                    })
                  }
                />
              </div>
            </div>

            {/* Packet Loss */}
            <div className="config-section">
              <h3>Packet Loss</h3>
              <div className="config-item">
                <label>Threshold (%):</label>
                <input
                  type="number"
                  value={metricsConfig.packet_loss_threshold}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      packet_loss_threshold: Number(e.target.value),
                    })
                  }
                />
              </div>
              <div className="config-item">
                <label>Score Penalty:</label>
                <input
                  type="number"
                  value={metricsConfig.packet_loss_penalty}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      packet_loss_penalty: Number(e.target.value),
                    })
                  }
                />
              </div>
            </div>

            {/* RTT */}
            <div className="config-section">
              <h3>Round-Trip Time (RTT)</h3>
              <div className="config-item">
                <label>Threshold (ms):</label>
                <input
                  type="number"
                  value={metricsConfig.rtt_threshold}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      rtt_threshold: Number(e.target.value),
                    })
                  }
                />
              </div>
              <div className="config-item">
                <label>Score Penalty:</label>
                <input
                  type="number"
                  value={metricsConfig.rtt_penalty}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      rtt_penalty: Number(e.target.value),
                    })
                  }
                />
              </div>
            </div>

            {/* Restart Count */}
            <div className="config-section">
              <h3>Restart Count</h3>
              <div className="config-item">
                <label>Threshold:</label>
                <input
                  type="number"
                  value={metricsConfig.restart_count_threshold}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      restart_count_threshold: Number(e.target.value),
                    })
                  }
                />
              </div>
              <div className="config-item">
                <label>Score Penalty:</label>
                <input
                  type="number"
                  value={metricsConfig.restart_count_penalty}
                  onChange={(e) =>
                    setMetricsConfig({
                      ...metricsConfig,
                      restart_count_penalty: Number(e.target.value),
                    })
                  }
                />
              </div>
            </div>
          </div>

          {configError && (
            <div
              style={{
                color: "#ef4444",
                padding: "10px",
                marginBottom: "10px",
                fontSize: "12px",
              }}
            >
              ⚠️ {configError}
            </div>
          )}

          <div className="modal-footer">
            <button
              className="btn-save"
              onClick={handleSaveConfig}
              disabled={configLoading}
            >
              {configLoading ? "Saving..." : "Save & Close"}
            </button>
            <button
              className="btn-reset"
              onClick={async () => {
                try {
                  const config = await metricsConfigService.getConfig();
                  setMetricsConfig(config);
                  alert("Reset to backend configuration");
                } catch (error) {
                  alert("Failed to reset configuration");
                }
              }}
            >
              Reset to Saved
            </button>
          </div>
        </div>
      </div>
    );
  };

  // Summary tiles, distribution charts and one card per node
  const renderStatsCards = () => {
    if (!healthStats) return null;
    const alerts = healthData?.alerts ?? [];
    const bySource = (src: string) =>
      alerts.filter((a) => a.source === src).length;
    const nodeEntries = Object.entries(healthData?.nodes ?? {}).sort((a, b) =>
      a[0].localeCompare(b[0]),
    );
    const bySeverity = (sev: string) =>
      alerts.filter((a) => a.severity === sev).length;

    return (
      <div className="ke-grid">
        <StatTile span={3} label="Pods" value={healthStats.totalPods} format={fmtInt} sub={`${healthStats.healthyPods} healthy, ${healthStats.unhealthyPods} unhealthy, ${healthStats.unknownPods} unknown`} />
        <StatTile span={3} label="Nodes" value={healthStats.totalNodes} format={fmtInt} sub={`${healthStats.healthyNodes} healthy, ${healthStats.unhealthyNodes} unhealthy`} />
        <StatTile span={3} label="Alerts" value={healthStats.criticalAlerts + healthStats.warningAlerts} format={fmtInt} status={healthStats.criticalAlerts > 0 ? "critical" : healthStats.warningAlerts > 0 ? "warning" : "good"} sub={`${healthStats.criticalAlerts} critical, ${healthStats.warningAlerts} warning`} />
        <div className="ke-tile" style={{ "--span": 3, "--accent": isConnected ? STATUS.good : STATUS.critical } as React.CSSProperties}>
          <div className="ke-tile-top"><span className="ke-tile-label">Health stream</span></div>
          <div className="ke-tile-value">{isConnected ? "Live" : "Offline"}</div>
          <div className="ke-tile-sub"><Pill status={isConnected ? "good" : "critical"}>{isConnected ? "Connected" : "Reconnecting"}</Pill></div>
        </div>

        <Panel title="Pod health" span={4}>
          <Donut label="Pods by health" center={<><b>{healthStats.totalPods}</b><span>pods</span></>} parts={[
            { label: "Healthy", value: healthStats.healthyPods, color: STATUS.good },
            { label: "Unhealthy", value: healthStats.unhealthyPods, color: STATUS.critical },
            { label: "Unknown", value: healthStats.unknownPods, color: STATUS.idle },
          ]} />
        </Panel>
        <Panel title="Alerts by severity" span={4}>
          <Donut label="Alerts by severity" center={<><b>{alerts.length}</b><span>alerts</span></>} parts={[
            { label: "Critical", value: bySeverity("critical"), color: STATUS.critical },
            { label: "Warning", value: bySeverity("warning"), color: STATUS.warning },
            { label: "Info", value: bySeverity("info"), color: STATUS.idle },
          ]} />
        </Panel>
        <Panel title="Alerts by source" span={4}>
          <Donut label="Alerts by source" center={<><b>{alerts.length}</b><span>alerts</span></>} parts={[
            { label: "Pods", value: bySource("pod"), color: SERIES[0] },
            { label: "Nodes", value: bySource("node"), color: SERIES[2] },
          ]} />
        </Panel>

        {nodeEntries.map(([name, n]) => (
          <button key={name} type="button" className={`ke-panel ke-nodecard ${selectedNode === name ? "active" : ""}`} style={{ "--span": nodeEntries.length <= 2 ? 6 : 4 } as React.CSSProperties} onClick={() => setSelectedNode(selectedNode === name ? "all" : name)} title="Filter pods by this node">
            <div className="ke-nodecard-head">
              <div><b>{n.node_name || name}</b><span>{n.node_ip}</span></div>
              <Pill status={!n.healthy ? "critical" : n.status === "healthy" ? "good" : "warning"}>{n.status}</Pill>
            </div>
            <div className="ke-nodecard-body">
              <div><span>Score</span><b>{n.health_score ?? "—"}</b></div>
              <div><span>Healthy pods</span><b>{n.healthy_pods} / {n.total_pods}</b></div>
              <div><span>Unhealthy</span><b>{n.unhealthy_pods}</b></div>
              <div><span>Unknown</span><b>{n.unknown_pods}</b></div>
            </div>
            {(n.health_reasons?.length ?? 0) > 0 && (
              <ul className="ke-reasons">{n.health_reasons!.map((r) => (<li key={r}>{r}</li>))}</ul>
            )}
          </button>
        ))}
      </div>
    );
  };

  // Render pod item
  const renderPodItem = (podData: { pod: PodHealth; node: string }) => {
    const { pod, node } = podData;
    const healthColor = healthService.getHealthColor(pod.healthy);
    const key = `${pod.namespace}/${pod.name}`;
    const isLoading = restartLoading.has(key);
    const isDown = downPods.has(key);
    const result = restartResult.get(key);
    let readyLabel = pod.ready ? "Ready" : "NotReady";
    if (isDown) readyLabel = "Restarting";
    let btnLabel = "Down Pod";
    if (isLoading) btnLabel = "…";
    else if (isDown) btnLabel = "DOWN";

    return (
      <div
        key={key}
        className={`pod-item-compact${isDown ? " pod-item-down" : ""}`}
      >
        <div className="pod-compact-left">
          <span className="pod-health-icon"><i className={`ke-hdot ${pod.healthy && !isDown ? "live" : ""}`} style={{ background: isDown ? STATUS.critical : healthColor }} title={isDown ? "Down" : pod.healthy ? "Healthy" : "Unhealthy"} /></span>
          <div>
            <div className="pod-compact-name">{pod.name}</div>
            <div className="pod-compact-meta">
              {pod.namespace} • {node}
            </div>
          </div>
        </div>

        <div className="pod-compact-middle">
          {isDown ? (
            <span className="badge-mini phase-down">DOWN</span>
          ) : (
            <span className={`badge-mini phase-${pod.phase.toLowerCase()}`}>
              {pod.phase}
            </span>
          )}
          <span className={`badge-mini ready-${pod.ready ? "true" : "false"}`}>
            {readyLabel}
          </span>
        </div>

        <div className="pod-compact-right">
          {pod.restart_count > 0 && (
            <span className="restart-badge">{pod.restart_count}↻</span>
          )}
          {pod.health_score !== undefined && !isDown && (
            <span className="score-badge" style={{ color: healthColor }}>
              {pod.health_score}
            </span>
          )}
          {result && (
            <span
              className={`pod-action-result ${result.success ? "success" : "error"}`}
              title={result.message}
            >
              {result.success ? "✓ Restarted" : "✗ Failed"}
            </span>
          )}
          <button
            type="button"
            className="pod-restart-btn"
            disabled={isLoading || isDown}
            onClick={() => setConfirmPod({ pod, node })}
            title="Down this pod — Kubernetes will restart it"
          >
            {btnLabel}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="health-monitoring-compact">
      {/* Header with Controls */}
      <div className="health-header-compact">
        <div className="header-left">
          <h1 className="page-title">Health</h1>
          <p className="page-subtitle">Node and pod health with live alerts</p>
        </div>
        <div className="header-right">
          <select
            value={selectedNode}
            onChange={(e) => setSelectedNode(e.target.value)}
            className="cluster-select"
          >
            <option value="all">All Nodes</option>
            {nodes.map((node) => (
              <option key={node} value={node}>
                {node}
              </option>
            ))}
          </select>

          <button
            onClick={handleRefreshData}
            className={`btn-icon ${refreshing ? "refreshing" : ""}`}
            disabled={refreshing}
            title="Refresh data"
          >
            <FiRefreshCw size={18} />
          </button>

          {/* <button 
            onClick={() => setShowConfig(!showConfig)} 
            className="btn-icon"
            title="Configure metrics"
          >
            <FiSettings size={18} />
          </button> */}
        </div>
      </div>

      {/* Compact Stats */}
      {renderStatsCards()}

      {/* Main Content - 2 Column Layout */}
      <div className="health-layout-2col">
        {/* Left: Pods List */}
        <div className="pods-container">
          {/* Filters */}
          <div className="filters-compact">
            <input
              type="text"
              placeholder="Search pods..."
              value={searchPod}
              onChange={(e) => setSearchPod(e.target.value)}
              className="search-tiny"
            />

            <select
              value={filterNamespace}
              onChange={(e) => setFilterNamespace(e.target.value)}
              className="filter-tiny"
            >
              <option value="all">All NS</option>
              {namespaces.map((ns) => (
                <option key={ns} value={ns}>
                  {ns}
                </option>
              ))}
            </select>

            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="filter-tiny"
            >
              <option value="all">All Status</option>
              <option value="healthy">Healthy</option>
              <option value="unhealthy">Issues</option>
              <option value="ready">Ready</option>
              <option value="not-ready">NotReady</option>
            </select>

            <div className="filter-count">
              {filteredPods.length} / {getAllPods().length}
            </div>
          </div>

          {/* Pods List */}
          {filteredPods.length === 0 ? (
            <div className="no-pods-msg">No pods found</div>
          ) : (
            <div className="pods-list-compact">
              {filteredPods.map((podData) => renderPodItem(podData))}
            </div>
          )}
        </div>

        {/* Right: Alerts */}
        <div className="alerts-container">
          <div className="alerts-header-compact">
            <FiAlertTriangle size={18} />
            <span>Recent Alerts ({recentAlerts.length})</span>
          </div>

          {recentAlerts.length === 0 ? (
            <div className="no-alerts-msg">No active alerts</div>
          ) : (
            <div className="alerts-list-compact">
              {recentAlerts.slice(0, 12).map((alert, idx) => (
                <div
                  key={idx}
                  className={`alert-item-tiny alert-${alert.severity}`}
                >
                  <div className="alert-msg-tiny">{alert.message}</div>
                  <div className="alert-time-tiny">
                    {new Date(alert.timestamp).toLocaleTimeString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Configuration Modal */}
      {renderConfigModal()}

      {/* Pod Restart Confirmation Modal */}
      {confirmPod && (
        <div className="modal-overlay" onClick={() => setConfirmPod(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Restart Pod</h2>
              <button
                type="button"
                className="modal-close"
                onClick={() => setConfirmPod(null)}
              >
                ✕
              </button>
            </div>
            <p
              style={{
                color: "#d6d6d6",
                lineHeight: 1.6,
                margin: "1rem 0 1.5rem",
              }}
            >
              Delete{" "}
              <strong style={{ color: "#fafafa" }}>
                {confirmPod.pod.name}
              </strong>{" "}
              in namespace{" "}
              <strong style={{ color: "#fafafa" }}>
                {confirmPod.pod.namespace}
              </strong>{" "}
              on node{" "}
              <strong style={{ color: "#fafafa" }}>{confirmPod.node}</strong>?{" "}
              Kubernetes will recreate it automatically if managed by a
              controller.
            </p>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-reset"
                onClick={() => setConfirmPod(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-save btn-danger"
                onClick={executeRestart}
              >
                Confirm Restart
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default HealthMonitoring;

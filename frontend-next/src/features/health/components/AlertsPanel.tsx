"use client";

import { useMemo, useState } from "react";
import { Flex, Segmented, Tabs, theme, Typography } from "antd";
import { formatDistanceToNowStrict } from "date-fns";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/common/feedback";
import { StatusText } from "@/components/common/StatusText";
import { useHealthAlerts } from "../hooks/use-health-actions";
import { severityTone } from "../utils/pod-status";
import type { HealthAlert, Severity } from "@/types/health";

type View = "active" | "history";
type Filter = "all" | Severity;

function describe(a: HealthAlert) {
  const target = a.pod_name ? `${a.namespace ?? ""}/${a.pod_name}` : a.node_name;
  const age = `${formatDistanceToNowStrict(new Date(a.timestamp))} ago`;
  const resolved = a.state === "resolved" && a.resolved_at ? ` · resolved ${formatDistanceToNowStrict(new Date(a.resolved_at))} ago` : "";
  return `${target} · ${age}${resolved}`;
}

export function AlertsPanel() {
  const { token } = theme.useToken();
  const { data, isLoading, error, refetch } = useHealthAlerts();
  const [view, setView] = useState<View>("active");
  const [severity, setSeverity] = useState<Filter>("all");

  const list = useMemo(() => {
    const source = view === "active" ? (data?.active ?? []) : (data?.history ?? []);
    const sorted = source
      .filter((a) => severity === "all" || a.severity === severity)
      .sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp));
    // An alert id repeats in history (the same alert fires and resolves many times),
    // so number repeats of the same id + timestamp to keep every key unique and stable.
    const seen = new Map<string, number>();
    return sorted.map((alert) => {
      const base = `${alert.id ?? alert.message}|${alert.timestamp}|${alert.state ?? ""}`;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return { alert, key: `${base}#${n}` };
    });
  }, [data, view, severity]);

  return (
    <>
      <Flex justify="space-between" align="center" wrap gap={8}>
        <Tabs
          size="small"
          activeKey={view}
          onChange={(k) => setView(k as View)}
          items={[
            { key: "active", label: `Active${data ? ` (${data.active?.length ?? 0})` : ""}` },
            { key: "history", label: "Resolved and history" },
          ]}
          style={{ marginBottom: 0 }}
        />
        <Segmented size="small" value={severity} onChange={(v) => setSeverity(v as Filter)} options={[{ value: "all", label: "All" }, { value: "critical", label: "Critical" }, { value: "warning", label: "Warning" }, { value: "info", label: "Info" }]} />
      </Flex>
      <div style={{ marginTop: 8 }}>
        {isLoading ? (
          <SkeletonRows rows={3} />
        ) : error ? (
          <ErrorState error={error} onRetry={() => refetch()} />
        ) : list.length === 0 ? (
          <EmptyState title={view === "active" ? "No active alerts" : "No alert history"} />
        ) : (
          <ul style={{ maxHeight: 420, overflowY: "auto", margin: 0, padding: 0, listStyle: "none" }}>
            {list.map(({ alert: a, key }) => (
              <li key={key} style={{ padding: "8px 0", borderBottom: `1px solid ${token.colorSplit}`, minWidth: 0 }}>
                <StatusText tone={severityTone[a.severity]} label={a.severity} />
                <div>{a.message}</div>
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>{describe(a)}</Typography.Text>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

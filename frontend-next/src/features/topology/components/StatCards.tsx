"use client";

import { Skeleton, theme } from "antd";
import { ApiOutlined, AlertOutlined, CloudServerOutlined, DatabaseOutlined, ThunderboltOutlined, WarningOutlined } from "@ant-design/icons";
import { useColorMode } from "@/app/providers";

export interface TopologyStats {
  nodes: number;
  controlPlanes: number;
  pods: number;
  running: number;
  services: number;
  live: number;
  warnings: number;
  critical: number;
}

function Ring({ value, colour, track }: { value: number; colour: string; track: string }) {
  const r = 17;
  const c = 2 * Math.PI * r;
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden>
      <circle cx="22" cy="22" r={r} fill="none" stroke={track} strokeWidth="4.5" />
      <circle
        cx="22"
        cy="22"
        r={r}
        fill="none"
        stroke={colour}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeDasharray={`${(c * Math.min(100, Math.max(0, value))) / 100} ${c}`}
        transform="rotate(-90 22 22)"
        style={{ transition: "stroke-dasharray 400ms ease" }}
      />
      <text x="22" y="25.5" textAnchor="middle" fontSize="10" fontWeight="700" fill={colour}>{Math.round(value)}%</text>
    </svg>
  );
}

/** Headline numbers above the map: icon tile, value, label. */
export function StatCards({ stats, loading }: { stats: TopologyStats; loading?: boolean }) {
  const { token } = theme.useToken();
  const { mode } = useColorMode();
  const dark = mode === "dark";
  const runningPct = stats.pods ? (stats.running / stats.pods) * 100 : 0;

  const cards: { key: string; value: string; label: string; colour: string; icon: React.ReactNode }[] = [
    { key: "nodes", value: String(stats.nodes), label: `Nodes · ${stats.controlPlanes} control plane`, colour: dark ? "#60a5fa" : "#2563eb", icon: <CloudServerOutlined /> },
    { key: "pods", value: String(stats.pods), label: "Total pods", colour: dark ? "#a78bfa" : "#7c3aed", icon: <DatabaseOutlined /> },
    { key: "running", value: `${stats.running} / ${stats.pods}`, label: "Running pods", colour: token.colorSuccess, icon: null },
    { key: "svc", value: String(stats.services), label: "Services", colour: dark ? "#c084fc" : "#9333ea", icon: <ApiOutlined /> },
    { key: "live", value: String(stats.live), label: "Live connections", colour: dark ? "#38bdf8" : "#0284c7", icon: <ThunderboltOutlined /> },
    { key: "warn", value: String(stats.warnings), label: "Warnings", colour: token.colorWarning, icon: <WarningOutlined /> },
    { key: "crit", value: String(stats.critical), label: "Critical", colour: token.colorError, icon: <AlertOutlined /> },
  ];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 14 }}>
      {cards.map((c) => (
        <div
          key={c.key}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "12px 14px",
            borderRadius: 12,
            border: `1px solid ${dark ? `${c.colour}33` : token.colorBorderSecondary}`,
            background: dark ? `linear-gradient(135deg, ${c.colour}17, rgba(255,255,255,0.015) 60%)` : `linear-gradient(135deg, ${c.colour}0d, #ffffff 60%)`,
            boxShadow: dark ? `inset 0 1px 0 ${c.colour}1f` : "0 1px 2px rgba(15,23,42,0.05)",
            minWidth: 0,
          }}
        >
          {c.icon ? (
            <span
              style={{
                display: "grid",
                placeItems: "center",
                width: 44,
                height: 44,
                flexShrink: 0,
                borderRadius: 12,
                fontSize: 21,
                color: c.colour,
                background: `linear-gradient(145deg, ${c.colour}${dark ? "3a" : "22"}, ${c.colour}${dark ? "12" : "08"})`,
                border: `1px solid ${c.colour}${dark ? "55" : "33"}`,
              }}
            >
              {c.icon}
            </span>
          ) : (
            <Ring value={runningPct} colour={c.colour} track={dark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)"} />
          )}
          <div style={{ minWidth: 0 }}>
            {loading ? (
              <Skeleton.Input active size="small" style={{ width: 60, minWidth: 60 }} />
            ) : (
              <div style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.15, color: token.colorText, fontVariantNumeric: "tabular-nums" }}>{c.value}</div>
            )}
            <div style={{ fontSize: 12, color: token.colorTextDescription, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.label}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

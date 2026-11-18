"use client";

import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { ApiOutlined, CodeSandboxOutlined, CrownOutlined, DatabaseOutlined, GlobalOutlined, HddOutlined } from "@ant-design/icons";
import type { ClusterPod } from "@/types/cluster";
import { monoFamily } from "@/lib/theme/tokens";

/** Colours resolved from the antd theme once per render of the map and passed to every node. */
export type MapPalette = {
  text: string;
  muted: string;
  faint: string;
  surface: string;
  raised: string;
  border: string;
  primary: string;
  ok: string;
  warn: string;
  crit: string;
  live: string;
  selector: string;
  redirect: string;
  dark: boolean;
};

export type PodChips = { dnsUs?: number; retrans?: number };

type Common = { palette: MapPalette };

export type HubNodeData = Common & { title: string; subtitle: string };
export type ClusterNodeData = Common & { name: string; role?: string; ip?: string; status: string; pods: number; accent: string; live: number };
export type HostNodeData = Common & {
  ip?: string;
  pods: ClusterPod[];
  accent: string;
  nsColour: (ns: string) => string;
  /** Aligned with `pods`. */
  chips: (PodChips | undefined)[];
  live: number;
};
export type PodNodeData = Common & { name: string; namespace: string; status: string; ip?: string; accent: string; nsColour: string; finding?: "high" | "medium" | "low"; live: number; chips?: PodChips };
export type ServiceNodeData = Common & { name: string; namespace: string; ip?: string; backends: number; nsColour: string };
export type ExternalNodeData = Common & { ip: string };

const healthy = (status: string) => ["running", "ready"].includes(status.toLowerCase());
const statusColour = (p: MapPalette, status: string) => {
  const s = status.toLowerCase();
  if (healthy(s)) return p.ok;
  if (s === "pending" || s === "succeeded") return p.warn;
  return p.crit;
};

/** Invisible handles: RouteEdge draws from node geometry, but React Flow needs one of each. */
function Anchors() {
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </>
  );
}

const ellipsis: React.CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

/** Icon tile used on cards and rows. */
function Tile({ colour, size = 30, children, p }: { colour: string; size?: number; children: React.ReactNode; p: MapPalette }) {
  return (
    <span
      style={{
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: size / 3.4,
        fontSize: size * 0.5,
        color: colour,
        background: `linear-gradient(145deg, ${colour}${p.dark ? "38" : "26"}, ${colour}${p.dark ? "14" : "0d"})`,
        border: `1px solid ${colour}${p.dark ? "55" : "40"}`,
      }}
    >
      {children}
    </span>
  );
}

function Chip({ label, value, colour, p }: { label: string; value: string; colour?: string; p: MapPalette }) {
  return (
    <span
      style={{
        display: "inline-flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        minWidth: 46,
        height: 32,
        padding: "0 6px",
        borderRadius: 7,
        background: p.dark ? "rgba(255,255,255,0.05)" : "rgba(15,23,42,0.04)",
        border: `1px solid ${p.dark ? "rgba(255,255,255,0.07)" : "rgba(15,23,42,0.06)"}`,
        lineHeight: 1.1,
      }}
    >
      <span style={{ fontSize: 8.5, fontWeight: 600, letterSpacing: 0.4, color: p.faint }}>{label}</span>
      <span style={{ fontSize: 11, fontWeight: 700, color: colour ?? p.text, fontVariantNumeric: "tabular-nums" }}>{value}</span>
    </span>
  );
}

const fmtDns = (us?: number) => (us == null || us <= 0 ? "—" : us >= 1000 ? `${(us / 1000).toFixed(us >= 10000 ? 0 : 1)}ms` : `${Math.round(us)}µs`);

function PodRow({ p, name, namespace, status, nsColour, live, chips, flag }: {
  p: MapPalette; name: string; namespace: string; status: string; nsColour: string; live: number; chips?: PodChips; flag?: string;
}) {
  const dns = chips?.dnsUs;
  return (
    <div
      title={`${namespace}/${name}`}
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 10,
        height: "100%",
        padding: "0 8px 0 10px",
        borderRadius: 9,
        boxSizing: "border-box",
        background: p.dark ? "rgba(255,255,255,0.035)" : "#ffffff",
        border: `1px solid ${p.dark ? "rgba(255,255,255,0.07)" : "rgba(15,23,42,0.08)"}`,
        boxShadow: p.dark ? "none" : "0 1px 2px rgba(15,23,42,0.05)",
        overflow: "hidden",
      }}
    >
      <span style={{ position: "relative" }}>
        <Tile p={p} colour={nsColour} size={26}><DatabaseOutlined /></Tile>
        <span style={{ position: "absolute", right: -2, bottom: -2, width: 8, height: 8, borderRadius: "50%", background: statusColour(p, status), border: `2px solid ${p.dark ? "#1b1f27" : "#fff"}` }} />
      </span>
      <div style={{ minWidth: 0, flex: 1, lineHeight: 1.25 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: p.text, ...ellipsis }}>{name}</div>
        <div style={{ fontSize: 10.5, color: p.muted, ...ellipsis }}>{namespace}</div>
      </div>
      <Chip p={p} label="LIVE" value={String(live)} colour={live ? p.live : p.faint} />
      <Chip p={p} label="DNS" value={fmtDns(dns)} colour={dns && dns > 10000 ? p.crit : dns && dns > 5000 ? p.warn : undefined} />
      {flag && <span title="Has a recommendation" style={{ position: "absolute", top: 0, right: 0, width: 0, height: 0, borderTop: `11px solid ${flag}`, borderLeft: "11px solid transparent" }} />}
    </div>
  );
}

/** Kubernetes-style helm wheel, drawn so it inherits the hub colour. */
function Wheel({ colour }: { colour: string }) {
  const spokes = Array.from({ length: 7 }, (_, i) => (i * 2 * Math.PI) / 7 - Math.PI / 2);
  return (
    <svg width="34" height="34" viewBox="-17 -17 34 34" aria-hidden>
      <circle r="9.5" fill="none" stroke={colour} strokeWidth="2.6" />
      <circle r="2.6" fill={colour} />
      {spokes.map((a, i) => (
        <g key={i}>
          <line x1={Math.cos(a) * 2.6} y1={Math.sin(a) * 2.6} x2={Math.cos(a) * 14} y2={Math.sin(a) * 14} stroke={colour} strokeWidth="2.2" strokeLinecap="round" />
          <circle cx={Math.cos(a) * 14} cy={Math.sin(a) * 14} r="1.9" fill={colour} />
        </g>
      ))}
    </svg>
  );
}

export const HubNode = memo(function HubNode({ data }: NodeProps<Node<HubNodeData>>) {
  const p = data.palette;
  const c = p.primary;
  return (
    <div style={{ position: "relative", width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center" }}>
      <Anchors />
      <div
        style={{
          width: 74,
          height: 74,
          display: "grid",
          placeItems: "center",
          clipPath: "polygon(50% 0, 93% 25%, 93% 75%, 50% 100%, 7% 75%, 7% 25%)",
          background: `linear-gradient(160deg, ${c}, ${p.dark ? "#1e3a8a" : "#1d4ed8"})`,
          filter: p.dark ? `drop-shadow(0 0 18px ${c}aa)` : `drop-shadow(0 6px 14px ${c}55)`,
          zIndex: 1,
        }}
      >
        <Wheel colour="#ffffff" />
      </div>
      <div
        style={{
          marginTop: -14,
          padding: "16px 26px 10px",
          borderRadius: 16,
          textAlign: "center",
          background: p.dark ? `linear-gradient(180deg, ${c}2e, ${c}12)` : `linear-gradient(180deg, #ffffff, ${c}0f)`,
          border: `1px solid ${c}${p.dark ? "88" : "55"}`,
          boxShadow: p.dark ? `0 0 26px ${c}44, inset 0 0 12px ${c}22` : `0 6px 18px ${c}22`,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 700, color: p.text, whiteSpace: "nowrap" }}>{data.title}</div>
        <div style={{ fontSize: 11, color: p.muted, whiteSpace: "nowrap", marginTop: 2 }}>{data.subtitle}</div>
      </div>
    </div>
  );
});

export const ClusterCard = memo(function ClusterCard({ data }: NodeProps<Node<ClusterNodeData>>) {
  const p = data.palette;
  const a = data.accent;
  const ok = healthy(data.status);
  const isCp = data.role === "control-plane" || data.role === "master";
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        borderRadius: 16,
        boxSizing: "border-box",
        border: `1.5px solid ${a}${p.dark ? "99" : "66"}`,
        background: p.dark ? `linear-gradient(180deg, ${a}26 0%, ${a}0c 38%, rgba(20,23,30,0.6) 100%)` : `linear-gradient(180deg, ${a}14 0%, #ffffff 34%)`,
        // Small blur radii: large ones are re-rasterised on every zoom frame.
        boxShadow: p.dark ? `0 0 12px ${a}2e, inset 0 1px 0 ${a}33` : `0 4px 12px ${a}1a`,
      }}
    >
      <Anchors />
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 16px 0" }}>
        <Tile p={p} colour={a} size={40}><CodeSandboxOutlined /></Tile>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 14.5, color: p.text, ...ellipsis }}>{data.name}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: p.muted, marginTop: 2, ...ellipsis }}>
            {isCp && <CrownOutlined style={{ color: a }} />}
            {isCp ? "Control plane" : "Worker"} · {data.pods} pods
            {data.ip && <span style={{ fontFamily: monoFamily }}> · {data.ip}</span>}
          </div>
        </div>
        <span
          style={{
            padding: "3px 10px",
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 600,
            color: ok ? p.ok : p.crit,
            background: `${ok ? p.ok : p.crit}${p.dark ? "26" : "18"}`,
            border: `1px solid ${ok ? p.ok : p.crit}55`,
          }}
        >
          {ok ? "Healthy" : data.status}
        </span>
      </div>
    </div>
  );
});

export const HostBand = memo(function HostBand({ data }: NodeProps<Node<HostNodeData>>) {
  const p = data.palette;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        borderRadius: 12,
        padding: "0 6px 6px",
        boxSizing: "border-box",
        border: `1px dashed ${data.accent}55`,
        background: "transparent",
      }}
    >
      <Anchors />
      <div style={{ display: "flex", alignItems: "center", gap: 6, height: 30, padding: "0 4px", fontSize: 10, fontWeight: 700, letterSpacing: 0.6, color: p.muted }}>
        <HddOutlined style={{ color: data.accent }} />
        HOST NETWORK
        {data.ip && <span style={{ fontFamily: monoFamily, fontWeight: 500, letterSpacing: 0 }}>{data.ip}</span>}
        {data.live > 0 && (
          <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 5, color: p.live, letterSpacing: 0 }}>
            <span className="rm-pulse" style={{ width: 6, height: 6, borderRadius: "50%", background: p.live }} />
            {data.live} live
          </span>
        )}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {data.pods.map((pod, i) => (
          <div key={`${pod.namespace}/${pod.name}`} style={{ height: 46 }}>
            <PodRow p={p} name={pod.name} namespace={pod.namespace} status={pod.status} nsColour={data.nsColour(pod.namespace)} live={0} chips={data.chips[i]} />
          </div>
        ))}
        {data.pods.length === 0 && <div style={{ height: 46, display: "grid", placeItems: "center", fontSize: 11, color: p.faint }}>node processes only</div>}
      </div>
    </div>
  );
});

export const PodCard = memo(function PodCard({ data }: NodeProps<Node<PodNodeData>>) {
  const p = data.palette;
  const flag = data.finding === "high" ? p.crit : data.finding === "medium" ? p.warn : data.finding === "low" ? p.primary : undefined;
  return (
    <div style={{ width: "100%", height: "100%" }}>
      <Anchors />
      <PodRow p={p} name={data.name} namespace={data.namespace} status={data.status} nsColour={data.nsColour} live={data.live} chips={data.chips} flag={flag} />
    </div>
  );
});

export const ServicePill = memo(function ServicePill({ data }: NodeProps<Node<ServiceNodeData>>) {
  const p = data.palette;
  return (
    <div
      title={`${data.namespace}/${data.name}`}
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "0 14px 0 8px",
        borderRadius: 999,
        boxSizing: "border-box",
        background: p.dark ? `linear-gradient(90deg, ${p.selector}2e, ${p.selector}10)` : `linear-gradient(90deg, ${p.selector}16, #ffffff)`,
        border: `1px solid ${p.selector}66`,
        boxShadow: p.dark ? `0 0 8px ${p.selector}22` : `0 2px 6px ${p.selector}1a`,
      }}
    >
      <Anchors />
      <span style={{ display: "grid", placeItems: "center", width: 32, height: 32, borderRadius: "50%", background: `linear-gradient(145deg, ${p.selector}, ${data.nsColour})`, color: "#fff", fontSize: 14, flexShrink: 0 }}>
        <ApiOutlined />
      </span>
      <div style={{ minWidth: 0, lineHeight: 1.25 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: p.text, ...ellipsis }}>{data.name}</div>
        <div style={{ fontSize: 10.5, color: p.muted, ...ellipsis }}>
          {data.namespace} · {data.backends} backend{data.backends === 1 ? "" : "s"}
          {data.ip && data.ip !== "None" ? "" : " · headless"}
        </div>
      </div>
    </div>
  );
});

export const ExternalPill = memo(function ExternalPill({ data }: NodeProps<Node<ExternalNodeData>>) {
  const p = data.palette;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 7,
        borderRadius: 10,
        boxSizing: "border-box",
        border: `1px dashed ${p.border}`,
        background: p.raised,
        color: p.muted,
        fontFamily: monoFamily,
        fontSize: 11,
      }}
    >
      <Anchors />
      <GlobalOutlined />
      {data.ip}
    </div>
  );
});

export const nodeTypes = { hub: HubNode, cluster: ClusterCard, host: HostBand, pod: PodCard, service: ServicePill, external: ExternalPill };

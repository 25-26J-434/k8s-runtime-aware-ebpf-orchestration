import { describe, expect, it } from "vitest";
import type { ClusterNode, TrackedConnection } from "@/types/cluster";
import { buildRouteGraph, hostId, podId, svcId } from "./route-graph";

// Shapes taken from a 3-node Kind cluster running Cilium.
const nodes: ClusterNode[] = [
  { name: "cp", ip: "172.19.0.2", role: "control-plane", status: "Ready", pods: [
    { name: "kube-apiserver-cp", namespace: "kube-system", ip: "172.19.0.2", status: "Running" },
    { name: "ebpf-daemon-a", namespace: "ebpf-telemetry", ip: "172.19.0.2", status: "Running" },
  ] },
  { name: "w1", ip: "172.19.0.4", role: "worker", status: "Ready", pods: [
    { name: "cilium-envoy-x", namespace: "kube-system", ip: "172.19.0.4", status: "Running" },
    { name: "coredns-1", namespace: "kube-system", ip: "10.244.2.199", status: "Running" },
    { name: "mongo-0", namespace: "mongo", ip: "10.244.2.88", status: "Running" },
  ] },
  { name: "w2", ip: "172.19.0.3", role: "worker", status: "Ready", pods: [
    { name: "coredns-2", namespace: "kube-system", ip: "10.244.1.246", status: "Running" },
  ] },
];

const flow = (src: string, sport: number, dst: string, dport: number, state = "CLOSE", srcPod = "", dstPod = ""): TrackedConnection => ({
  source_ip: src, source_port: sport, source_pod: srcPod, dest_ip: dst, dest_port: dport, dest_pod: dstPod, state,
  last_srtt_us: 0, last_min_rtt_us: 0, cwnd: 0, event_count: 1, first_seen: "2026-11-17T10:00:00Z", last_seen: "2026-11-17T10:00:05Z",
  is_established: state === "ESTABLISHED",
});

describe("buildRouteGraph", () => {
  it("puts hostNetwork pods on the node's host endpoint instead of guessing one pod", () => {
    const g = buildRouteGraph({ nodes, services: [], connections: [flow("172.19.0.4", 40000, "172.19.0.2", 6443, "ESTABLISHED", "kube-system/cilium-envoy-x")], redirects: [] });
    const r = g.routes.find((x) => x.kind === "traffic")!;
    expect(r.from).toBe(hostId("w1"));
    expect(r.to).toBe(hostId("cp"));
    expect(r.ports).toEqual([6443]);
    expect(r.live).toBe(1);
    expect(g.endpoints.has(podId("kube-system", "cilium-envoy-x"))).toBe(false);
  });

  it("attributes Cilium host addresses to their node by pod CIDR", () => {
    const g = buildRouteGraph({ nodes, services: [], connections: [
      flow("10.244.2.250", 41000, "10.244.2.88", 27017),
      flow("10.244.1.195", 41001, "10.244.2.88", 27017),
    ], redirects: [] });
    const froms = g.routes.filter((r) => r.kind === "traffic").map((r) => r.from).sort();
    expect(froms).toEqual([hostId("w1"), hostId("w2")]);
  });

  it("assigns the one unclaimed pod CIDR to the one node without pod-network pods", () => {
    const g = buildRouteGraph({ nodes, services: [], connections: [flow("10.244.0.182", 41000, "10.244.2.199", 53)], redirects: [] });
    expect(g.routes.find((r) => r.kind === "traffic")?.from).toBe(hostId("cp"));
  });

  it("folds reply flows into the client → server route, even with low client ports", () => {
    const g = buildRouteGraph({ nodes, services: [], connections: [
      flow("10.244.2.199", 3000, "10.244.2.88", 27017),
      flow("10.244.2.88", 27017, "10.244.2.199", 3000),
    ], redirects: [] });
    const traffic = g.routes.filter((r) => r.kind === "traffic");
    expect(traffic).toHaveLength(1);
    expect(traffic[0]?.from).toBe(podId("kube-system", "coredns-1"));
    expect(traffic[0]?.to).toBe(podId("mongo", "mongo-0"));
    expect(traffic[0]?.flows).toBe(2);
    expect(traffic[0]?.ports).toEqual([27017]);
  });

  it("undoes the byte-swapped source ports older daemons report", () => {
    // 36895 is 8080 byte-swapped; this is the reply half of host w1 → host cp :8080.
    const g = buildRouteGraph({ nodes, services: [], connections: [flow("172.19.0.2", 36895, "172.19.0.4", 41234)], redirects: [] });
    const r = g.routes.find((x) => x.kind === "traffic")!;
    expect(`${r.from}>${r.to}`).toBe(`${hostId("w1")}>${hostId("cp")}`);
    expect(r.ports).toEqual([8080]);
  });

  it("keeps opposite-direction traffic as two routes", () => {
    const g = buildRouteGraph({ nodes, services: [], connections: [
      flow("172.19.0.2", 41000, "10.244.2.199", 53),
      flow("10.244.2.199", 42000, "172.19.0.2", 6443),
    ], redirects: [] });
    const traffic = g.routes.filter((r) => r.kind === "traffic");
    expect(traffic.map((r) => `${r.from}>${r.to}`).sort()).toEqual([
      `${hostId("cp")}>${podId("kube-system", "coredns-1")}`,
      `${podId("kube-system", "coredns-1")}>${hostId("cp")}`,
    ]);
    expect(traffic.every((r) => r.bidirectional)).toBe(true);
  });

  it("drops self traffic and links services to backends, including host-network ones", () => {
    const g = buildRouteGraph({
      nodes,
      services: [
        { name: "kube-dns", namespace: "kube-system", cluster_ip: "10.96.0.10", type: "ClusterIP", pods: [
          { name: "coredns-1", namespace: "kube-system", ip: "10.244.2.199", status: "Running" },
          { name: "coredns-2", namespace: "kube-system", ip: "10.244.1.246", status: "Running" },
        ] },
        { name: "ebpf-daemon", namespace: "ebpf-telemetry", cluster_ip: "10.96.1.1", type: "ClusterIP", pods: [
          { name: "ebpf-daemon-a", namespace: "ebpf-telemetry", ip: "172.19.0.2", status: "Running" },
        ] },
      ],
      connections: [flow("172.19.0.4", 40000, "172.19.0.4", 8080)],
      redirects: [],
    });
    expect(g.routes.filter((r) => r.kind === "traffic")).toHaveLength(0);
    const sel = g.routes.filter((r) => r.kind === "selector").map((r) => `${r.from}>${r.to}`).sort();
    expect(sel).toEqual([
      `${svcId("ebpf-telemetry", "ebpf-daemon")}>${hostId("cp")}`,
      `${svcId("kube-system", "kube-dns")}>${podId("kube-system", "coredns-1")}`,
      `${svcId("kube-system", "kube-dns")}>${podId("kube-system", "coredns-2")}`,
    ]);
  });
});

"use client";

import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import type { ClusterService, ConnectionTopology, DnatTable } from "@/types/cluster";

const FLOW_POLL_MS = 3_000;
const SERVICE_POLL_MS = 15_000;

/**
 * The three route sources. Each fails on its own so a missing endpoint (the DNAT map is
 * absent when the routing component is not loaded) never blanks the map.
 * `paused` stops polling and keeps the last picture.
 */
export function useRouteSources(paused: boolean) {
  const connections = useQuery({
    queryKey: ["topology", "connections"],
    queryFn: ({ signal }) => apiRequest<ConnectionTopology>(endpoints.connections, { query: { filter: "all" }, signal }),
    refetchInterval: paused ? false : FLOW_POLL_MS,
    placeholderData: (p) => p,
    retry: 1,
  });

  const services = useQuery({
    queryKey: ["topology", "services"],
    queryFn: ({ signal }) => apiRequest<{ services: ClusterService[] | null }>(endpoints.services, { signal }),
    refetchInterval: paused ? false : SERVICE_POLL_MS,
    placeholderData: (p) => p,
    retry: 1,
  });

  const dnat = useQuery({
    queryKey: ["topology", "dnat"],
    queryFn: ({ signal }) => apiRequest<DnatTable>(endpoints.dnatEntries, { signal }),
    refetchInterval: paused ? false : FLOW_POLL_MS * 2,
    placeholderData: (p) => p,
    retry: false,
  });

  return {
    connections: connections.data?.connections ?? [],
    services: services.data?.services ?? [],
    redirects: dnat.data?.entries ?? [],
    /** Node whose daemon answered; flows are only what that node's eBPF probes saw. */
    reportingNode: dnat.data?.node ?? null,
    flowsUpdatedAt: connections.dataUpdatedAt,
    flowsError: connections.error,
  };
}

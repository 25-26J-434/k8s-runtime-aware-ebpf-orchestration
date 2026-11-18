"use client";

import { create } from "zustand";

/**
 * What the pointer is over on the route map (an endpoint id, "node:<name>" or "route:<id>").
 * Kept out of React state in TopologyView so hovering re-renders only the map, not the page.
 */
interface HoverState {
  hover: string | null;
  setHover: (key: string | null) => void;
}

export const useTopologyHover = create<HoverState>((set) => ({
  hover: null,
  setHover: (hover) => set((s) => (s.hover === hover ? s : { hover })),
}));

let leaveTimer: ReturnType<typeof setTimeout> | undefined;

/** Enter is immediate; leave waits a beat so sweeping between cards does not flash the whole map. */
export function hoverEnter(key: string) {
  clearTimeout(leaveTimer);
  useTopologyHover.getState().setHover(key);
}

export function hoverLeave() {
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => useTopologyHover.getState().setHover(null), 70);
}

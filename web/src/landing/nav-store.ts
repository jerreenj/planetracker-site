import { useSyncExternalStore } from "react";
import type { StoryNav } from "./story-engine";

/**
 * Where the reader is in the story. The scroll engine writes it at most a
 * few times per visit; only the top bar and the docks read it, so the rest
 * of the page (which the engine animates directly) never re-renders.
 */
let state: StoryNav = { scene: "hero", visible: false };
const listeners = new Set<() => void>();

export const navStore = {
  set(next: StoryNav) {
    if (next.scene === state.scene && next.visible === state.visible) return;
    state = next;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: () => state,
};

export function useStoryNav() {
  return useSyncExternalStore(navStore.subscribe, navStore.get, navStore.get);
}

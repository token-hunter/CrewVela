import type { RoundtableNativeChildRef } from "./roundtableModel";

export type RelatedOpenLocation = "right" | "main";
const preferenceKey = "crewvela-roundtable-related-location";

export function getRelatedOpenLocation(): RelatedOpenLocation {
  try { return localStorage.getItem(preferenceKey) === "main" ? "main" : "right"; }
  catch { return "right"; }
}

export function saveRelatedOpenLocation(location: RelatedOpenLocation) {
  try { localStorage.setItem(preferenceKey, location); }
  catch { /* A restricted webview can keep the current settings control usable. */ }
}

export function relatedOpenInMain(event: { ctrlKey: boolean; button: number }) {
  return event.ctrlKey || event.button === 1 || getRelatedOpenLocation() === "main";
}

export function nativeChildTab(ref: RoundtableNativeChildRef): `subagent:${string}` {
  return `subagent:${ref.threadId}:${ref.roundId}:${ref.stepId}:${ref.childId}`;
}

export function readNativeChildTab(tab: string): RoundtableNativeChildRef {
  const [, threadId, roundId, stepId, childId] = tab.split(":");
  return { threadId, roundId, stepId, childId };
}

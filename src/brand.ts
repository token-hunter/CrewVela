export const PRODUCT_FULL_NAME = "CrewVela";
export const PRODUCT_SUBTITLE = "本地 Agent 工作台";

const NOTIFICATION_BRAND_PREFIX = /^CrewVela(?:\s*·\s*\u534f\u5e06)?(?:\s*·\s*|\s+|$)/i;

export function normalizeNotificationTitle(title: string): string {
  let normalized = title.trim();
  while (NOTIFICATION_BRAND_PREFIX.test(normalized)) {
    normalized = normalized.replace(NOTIFICATION_BRAND_PREFIX, "").trim();
  }
  return normalized || "通知";
}

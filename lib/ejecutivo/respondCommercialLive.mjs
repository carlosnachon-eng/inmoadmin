export const LIVE_MODE = "direct_poll_live";
export const LIVE_BATCH_SIZE = 100;
export const LIVE_FRESH_MS = 2 * 60 * 60 * 1000;
export const LIVE_RUN_STALE_MS = 4 * 60 * 1000;

const RESPOND_ORIGIN = "https://api.respond.io";

export function livePollingEnabled(env = process.env) {
  return env.VERCEL_ENV === "production"
    && env.NEXT_PUBLIC_SUPABASE_URL === "https://bnzrnizrmonjxlktbhlp.supabase.co"
    && env.RESPOND_COMMERCIAL_LIVE_POLL_ENABLED === "true"
    && Boolean(env.RESPOND_IO_TOKEN || env.RESPOND_IO_API_TOKEN)
    && Boolean(env.CRON_SECRET);
}

export function liveListBody() {
  return {
    search: "",
    timezone: "America/Mexico_City",
    filter: { $and: [{ category: "contactField", field: "status", operator: "isEqualTo", value: "open" }] },
  };
}

export function safeListCursor(value) {
  if (!value) return null;
  const url = new URL(value, RESPOND_ORIGIN);
  if (url.origin !== RESPOND_ORIGIN || !["/v2/contact/list", "/contact/list"].includes(url.pathname)) {
    throw new Error("respond_list_cursor_invalid");
  }
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => !["limit", "cursorId"].includes(key)) || !url.searchParams.get("cursorId")) {
    throw new Error("respond_list_cursor_invalid");
  }
  // respondRequest prefixes relative paths with /v2. Normalize pagination URLs
  // from Respond.io (which include /v2) so the next request does not use /v2/v2.
  return `/contact/list${url.search}`;
}

export function assertOpenList(contacts) {
  if (!Array.isArray(contacts) || contacts.some((contact) => !contact?.id || contact.status !== "open")) {
    throw new Error("respond_open_filter_unverified");
  }
  const ids = contacts.map((contact) => String(contact.id));
  if (new Set(ids).size !== ids.length) throw new Error("respond_list_duplicate_contact");
  return ids;
}

export function liveSnapshot(snapshot) {
  return {
    ...snapshot,
    metadata: { ...snapshot.metadata, sync_mode: LIVE_MODE },
  };
}

export function isCurrentLiveSnapshot(snapshot, now = Date.now()) {
  const timestamp = Date.parse(snapshot?.respond_last_synced_at || "");
  return snapshot?.metadata?.sync_mode === LIVE_MODE
    && Number.isFinite(timestamp)
    && now >= timestamp
    && now - timestamp <= LIVE_FRESH_MS;
}

export function liveRunMetadata({ cursor = null, nextCursor = null, cycleStartedAt = null, contactsSeen = 0, contactsUpdated = 0, contactsExcluded = 0, errors = 0, paused = false } = {}) {
  return { mode: LIVE_MODE, cursor, next_cursor: nextCursor, cycle_started_at: cycleStartedAt, contacts_seen: contactsSeen,
    contacts_updated: contactsUpdated, contacts_excluded: contactsExcluded, errors, paused };
}

export function seenInCompleteCycle(snapshot, cycleStartedAt) {
  if (!cycleStartedAt) return true;
  const seen = Date.parse(snapshot?.respond_last_synced_at || "");
  const started = Date.parse(cycleStartedAt);
  return Number.isFinite(seen) && Number.isFinite(started) && seen >= started;
}

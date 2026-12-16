import assert from "node:assert/strict";
import test from "node:test";
import {
  LIVE_MODE, LIVE_BATCH_SIZE, LIVE_FRESH_MS, assertOpenList, isCurrentLiveSnapshot,
  liveListBody, livePollingEnabled, liveRunMetadata, safeListCursor, seenInCompleteCycle,
} from "../lib/ejecutivo/respondCommercialLive.mjs";
import { classifyDirectRead } from "../lib/ejecutivo/respondFiveContactPilot.mjs";

test("el cron falla cerrado fuera de Producción o sin interruptor/credenciales", () => {
  const env = { VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://bnzrnizrmonjxlktbhlp.supabase.co",
    RESPOND_COMMERCIAL_LIVE_POLL_ENABLED: "true", RESPOND_IO_TOKEN: "fixture", CRON_SECRET: "fixture" };
  assert.equal(livePollingEnabled(env), true);
  for (const key of ["RESPOND_COMMERCIAL_LIVE_POLL_ENABLED", "RESPOND_IO_TOKEN", "CRON_SECRET"]) {
    assert.equal(livePollingEnabled({ ...env, [key]: "" }), false);
  }
  assert.equal(livePollingEnabled({ ...env, VERCEL_ENV: "preview" }), false);
  assert.equal(livePollingEnabled({ ...env, NEXT_PUBLIC_SUPABASE_URL: "https://hjfwjnejbcpmknvfpdcq.supabase.co" }), false);
});

test("sólo el filtro explícito de conversaciones abiertas puede alimentar el lote", () => {
  assert.equal(LIVE_BATCH_SIZE, 100);
  assert.deepEqual(liveListBody().filter.$and, [{ category: "contactField", field: "status", operator: "isEqualTo", value: "open" }]);
  assert.deepEqual(assertOpenList([{ id: 1, status: "open" }, { id: 2, status: "open" }]), ["1", "2"]);
  assert.throws(() => assertOpenList([{ id: 1, status: "closed" }]), /respond_open_filter_unverified/);
  assert.throws(() => assertOpenList([{ id: 1, status: "open" }, { id: 1, status: "open" }]), /duplicate/);
});

test("el cursor sólo acepta el endpoint de lista de Respond y no repite ni redirige a otra API", () => {
  assert.equal(safeListCursor("https://api.respond.io/v2/contact/list?limit=50&cursorId=123"), "/contact/list?limit=50&cursorId=123");
  assert.equal(safeListCursor("/v2/contact/list?limit=50&cursorId=123"), "/contact/list?limit=50&cursorId=123");
  assert.equal(safeListCursor("/contact/list?limit=50&cursorId=123"), "/contact/list?limit=50&cursorId=123");
  assert.throws(() => safeListCursor("https://attacker.test/v2/contact/list?cursorId=123"), /invalid/);
  assert.throws(() => safeListCursor("https://api.respond.io/v2/contact/id:1?cursorId=123"), /invalid/);
  assert.throws(() => safeListCursor("https://api.respond.io/v2/contact/list?limit=50"), /invalid/);
});

test("los snapshots viejos o sin lectura completa no se presentan como pendientes actuales", () => {
  const now = Date.parse("2026-12-15T18:00:00Z");
  const snapshot = { metadata: { sync_mode: LIVE_MODE, message_pages_read: 1, unanswered_state: "waiting_inbound" },
    respond_last_synced_at: new Date(now - 10_000).toISOString(), respond_conversation_status: "open",
    respond_unanswered_since: new Date(now - 30_000).toISOString() };
  assert.equal(isCurrentLiveSnapshot(snapshot, now), true);
  assert.equal(classifyDirectRead(snapshot, { now, maxSyncedAgeMs: LIVE_FRESH_MS }).status, "atencion_pendiente_verificada");
  const stale = { ...snapshot, respond_last_synced_at: new Date(now - LIVE_FRESH_MS - 1).toISOString() };
  assert.equal(isCurrentLiveSnapshot(stale, now), false);
  assert.equal(classifyDirectRead(stale, { now, maxSyncedAgeMs: LIVE_FRESH_MS }).status, "datos_insuficientes");
});

test("el estado del lote conserva cursor y cobertura, sin tocar trabajos comerciales", () => {
  assert.deepEqual(liveRunMetadata({ cursor: "/v2/contact/list?cursorId=1", nextCursor: null, cycleStartedAt: "2026-12-15T18:00:00Z", contactsSeen: 100 }), {
    mode: LIVE_MODE, cursor: "/v2/contact/list?cursorId=1", next_cursor: null,
    cycle_started_at: "2026-12-15T18:00:00Z", contacts_seen: 100,
    contacts_updated: 0, contacts_excluded: 0, errors: 0, paused: false,
  });
});

test("tras un recorrido completo no se muestran contactos que ya salieron de la lista abierta", () => {
  const cycle = "2026-12-15T18:00:00Z";
  assert.equal(seenInCompleteCycle({ respond_last_synced_at: cycle }, cycle), true);
  assert.equal(seenInCompleteCycle({ respond_last_synced_at: "2026-12-15T17:59:59Z" }, cycle), false);
  assert.equal(seenInCompleteCycle({ respond_last_synced_at: "2026-12-15T18:00:01Z" }, cycle), true);
  assert.equal(seenInCompleteCycle({ respond_last_synced_at: null }, cycle), false);
  assert.equal(seenInCompleteCycle({ respond_last_synced_at: "2026-12-15T17:59:59Z" }, null), true);
});

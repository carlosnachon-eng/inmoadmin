import { timingSafeEqual } from "crypto";
import { assertSupabaseEnvironment, getAdminSupabase } from "../../../lib/ejecutivo/workCenter";
import {
  buildMissingRespondSnapshot, buildRespondSnapshot, fetchRespondContact,
  readRespondMessages, respondItems, respondPaginationNext, respondRequest,
  respondMessageTimestamp, latestRespondRelevantMessage,
} from "../../../lib/ejecutivo/respondSync";
import {
  LIVE_BATCH_SIZE, LIVE_MODE, LIVE_RUN_STALE_MS, assertOpenList,
  liveListBody, livePollingEnabled, liveRunMetadata, liveSnapshot, safeListCursor,
} from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { commercialObservation, OBSERVATION_KEY } from "../../../lib/ejecutivo/commercialDemandSnapshot.mjs";
import { phoneMatchDiagnostic } from "../../../lib/ejecutivo/respondOpportunityContext.mjs";

export const config = { maxDuration: 240 };

function authorized(req) {
  const expected = process.env.CRON_SECRET;
  const actual = req.headers.authorization || "";
  if (!expected) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(`Bearer ${expected}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function latestRun(admin, status = null) {
  let query = admin.from("gv_respond_sync_runs").select("id,status,started_at,metadata")
    .contains("metadata", { mode: LIVE_MODE }).order("started_at", { ascending: false }).limit(1);
  if (status) query = query.eq("status", status);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

async function readOpenPage(cursor) {
  const path = cursor || "/contact/list";
  const body = await respondRequest(path, {
    method: "POST",
    params: cursor ? undefined : { limit: LIVE_BATCH_SIZE },
    body: liveListBody(),
  });
  const contacts = respondItems(body);
  if (contacts.length > LIVE_BATCH_SIZE) throw new Error("respond_list_limit_unverified");
  assertOpenList(contacts);
  const nextCursor = safeListCursor(respondPaginationNext(body));
  if (!contacts.length && nextCursor) throw new Error("respond_empty_page_with_cursor");
  if (nextCursor === cursor) throw new Error("respond_list_cursor_stuck");
  return { contacts, nextCursor };
}

async function buildBatch(admin, contacts, profiles, clients) {
  const ids = contacts.map((contact) => String(contact.id));
  const { data: existing, error } = await admin.from("gv_respond_contact_snapshots")
    .select("*").in("respond_contact_id", ids);
  if (error) throw error;
  const byId = new Map((existing || []).map((row) => [row.respond_contact_id, row]));
  const snapshots = [];
  let excluded = 0;
  const phoneAudit = clients ? { scope: "sales_relevant_open", compared: 0, statuses: {}, formats: {}, sources: {} } : null;
  for (const listed of contacts) {
    const id = String(listed.id);
    const previous = byId.get(id) || null;
    let snapshot;
    let contact = null;
    try {
      contact = await fetchRespondContact(id);
      if (String(contact.id) !== id) throw new Error("respond_contact_id_mismatch");
      const { messages, pagesRead } = await readRespondMessages(id, 1);
      snapshot = buildRespondSnapshot({ contact, messages, profiles, existingSnapshot: previous,
        messagePagesRead: pagesRead });
      // Observe only the already-fetched recent page. Never issue more Respond
      // requests, mutate contacts or prevent the existing sync from completing.
      if (process.env.COMMERCIAL_DEMAND_CAPTURE_ENABLED === "true") {
        try {
          const normalized = messages.map(message => ({ ...message, timestamp: respondMessageTimestamp(message) }));
          const observation = commercialObservation(snapshot, normalized, latestRespondRelevantMessage(messages));
          if (observation) snapshot.metadata = { ...snapshot.metadata, [OBSERVATION_KEY]: observation };
        } catch {
          // No raw message/error details in logs. Absence is exposed as missing coverage.
        }
      }
    } catch (error) {
      if (error?.public?.status !== 404) throw error;
      if (!previous) continue;
      snapshot = buildMissingRespondSnapshot({ respondContactId: id, existingSnapshot: previous });
    }
    if (!snapshot.sales_relevant || snapshot.respond_conversation_status !== "open") excluded += 1;
    if (phoneAudit && snapshot.sales_relevant && snapshot.respond_conversation_status === "open" && contact) {
      const diagnostic = phoneMatchDiagnostic(contact, clients);
      phoneAudit.compared += 1;
      phoneAudit.statuses[diagnostic.status] = (phoneAudit.statuses[diagnostic.status] || 0) + 1;
      phoneAudit.formats[diagnostic.format] = (phoneAudit.formats[diagnostic.format] || 0) + 1;
      phoneAudit.sources[diagnostic.source] = (phoneAudit.sources[diagnostic.source] || 0) + 1;
      // Only the match class is retained; the phone and possible client ID are not.
      snapshot.metadata = { ...snapshot.metadata, phone_match_status: diagnostic.status };
    }
    if (snapshot.sales_relevant || previous) snapshots.push(liveSnapshot(snapshot));
  }
  return { snapshots, excluded, phoneAudit };
}

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ ok: false });
  if (!authorized(req)) return res.status(401).json({ ok: false });
  if (!livePollingEnabled()) return res.status(200).json({ ok: true, enabled: false });

  let runId = null;
  const admin = getAdminSupabase();
  try {
    assertSupabaseEnvironment();
    const recent = await latestRun(admin);
    if (recent?.metadata?.paused) return res.status(200).json({ ok: true, enabled: false, paused: true });
    if (recent?.status === "running") {
      const age = Date.now() - Date.parse(recent.started_at);
      if (age < LIVE_RUN_STALE_MS) return res.status(200).json({ ok: true, skipped: "run_in_progress" });
      const { error } = await admin.from("gv_respond_sync_runs")
        .update({ status: "failed", finished_at: new Date().toISOString(), stopped_reason: "stale_live_run" })
        .eq("id", recent.id).eq("status", "running");
      if (error) throw error;
    }
    const completed = await latestRun(admin, "completed");
    const cursor = safeListCursor(completed?.metadata?.next_cursor);
    const cycleStartedAt = cursor ? completed?.metadata?.cycle_started_at || null : new Date().toISOString();
    const { data: run, error: startError } = await admin.from("gv_respond_sync_runs")
      .insert({ status: "running", current_cursor: cursor, metadata: liveRunMetadata({ cursor, cycleStartedAt }) })
      .select("id").single();
    if (startError?.code === "23505") return res.status(200).json({ ok: true, skipped: "run_in_progress" });
    if (startError) throw startError;
    runId = run.id;
    const { contacts, nextCursor } = await readOpenPage(cursor);
    const { data: profiles, error: profileError } = await admin.from("profiles")
      .select("id,email,full_name,role_id,active").eq("active", true);
    if (profileError) throw profileError;
    // Read-only, best-effort audit. A failed directory read must not stop the existing sync.
    const { data: clients, error: clientsError } = await admin.from("clientes")
      .select("id,telefono").limit(1000);
    const completeClients = !clientsError && (clients || []).length < 1000 ? clients : null;
    const { snapshots, excluded, phoneAudit } = await buildBatch(admin, contacts, profiles || [], completeClients);
    if (snapshots.length) {
      const { error } = await admin.from("gv_respond_contact_snapshots")
        .upsert(snapshots, { onConflict: "respond_contact_id" });
      if (error) throw error;
    }
    const metadata = liveRunMetadata({ cursor, nextCursor, cycleStartedAt, contactsSeen: contacts.length,
      contactsUpdated: snapshots.length, contactsExcluded: excluded });
    metadata.phone_audit = phoneAudit || { scope: "sales_relevant_open", unavailable: "client_directory_incomplete" };
    const { error: doneError } = await admin.from("gv_respond_sync_runs")
      .update({ status: "completed", finished_at: new Date().toISOString(), current_cursor: nextCursor,
        last_confirmed_cursor: cursor, batch_number: 1, contacts_processed: contacts.length,
        snapshots_upserted: snapshots.length, contacts_ignored_outside_sales: excluded,
        coverage_complete: !nextCursor, metadata, updated_at: new Date().toISOString() })
      .eq("id", runId).eq("status", "running");
    if (doneError) throw doneError;
    return res.status(200).json({ ok: true, enabled: true, seen: contacts.length,
      updated: snapshots.length, excluded, cycleComplete: !nextCursor });
  } catch (error) {
    const errorCode = String(error?.public?.code || error?.code || "live_batch_error").slice(0, 80);
    if (runId) await admin.from("gv_respond_sync_runs")
      .update({ status: "failed", finished_at: new Date().toISOString(), stopped_reason: "live_batch_failed",
        last_error: errorCode })
      .eq("id", runId).eq("status", "running");
    console.error("[respond-commercial-live]", errorCode);
    return res.status(503).json({ ok: false, error: "No se actualizó el lote; los datos anteriores se marcarán por antigüedad." });
  }
}


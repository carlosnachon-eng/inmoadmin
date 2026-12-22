import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase, respondInboxLink } from "../../../lib/ejecutivo/workCenter";
import { classifyDirectRead } from "../../../lib/ejecutivo/respondFiveContactPilot.mjs";
import { LIVE_FRESH_MS, LIVE_MODE, isCurrentLiveSnapshot, seenInCompleteCycle } from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { canReadCurrentCommercialView, isManagerCommercialSnapshot } from "../../../lib/ejecutivo/managerCommercialView.mjs";

const COLUMNS = "respond_contact_id,mapped_profile_id,respond_assignee_email,respond_conversation_status,respond_last_inbound_at,respond_last_outbound_at,respond_last_human_outbound_at,respond_unanswered_since,respond_last_synced_at,respond_record_active,respond_blocked,sales_relevant,atn_area,atn_servicio,atn_proxima_accion,metadata";

async function allLiveRows(admin) {
  const rows = [];
  let afterId = null;
  for (let page = 0; page < 10; page += 1) {
    let query = admin.from("gv_respond_contact_snapshots").select(COLUMNS)
      .contains("metadata", { sync_mode: LIVE_MODE })
      .eq("sales_relevant", true).eq("respond_conversation_status", "open")
      .eq("respond_record_active", true).eq("respond_blocked", false)
      .order("respond_contact_id", { ascending: true })
      .limit(1000);
    if (afterId) query = query.gt("respond_contact_id", afterId);
    const { data, error } = await query;
    if (error) throw error;
    rows.push(...(data || []));
    if ((data || []).length < 1000) return { rows, truncated: false };
    afterId = String(data.at(-1).respond_contact_id);
  }
  return { rows, truncated: true };
}

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ ok: false });
  const token = authHeaderToken(req);
  if (!token) return res.status(401).json({ ok: false });
  try {
    assertSupabaseEnvironment();
    const scoped = getServerSupabase(token);
    const { data: { user }, error: authError } = await scoped.auth.getUser();
    if (authError || !user) return res.status(401).json({ ok: false });
    const admin = getAdminSupabase();
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("id,role_id,active").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!canReadCurrentCommercialView(profile)) return res.status(403).json({ ok: false });
    const isDirection = profile.role_id === "admin";
    const [live, profilesResult, runsResult, cycleResult] = await Promise.all([
      allLiveRows(admin),
      admin.from("profiles").select("id,full_name,email,role_id,active").eq("active", true),
      admin.from("gv_respond_sync_runs").select("status,started_at,finished_at,metadata")
        .contains("metadata", { mode: LIVE_MODE }).order("started_at", { ascending: false }).limit(1).maybeSingle(),
      admin.from("gv_respond_sync_runs").select("finished_at,metadata")
        .contains("metadata", { mode: LIVE_MODE }).eq("coverage_complete", true)
        .order("finished_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (profilesResult.error || runsResult.error || cycleResult.error) throw profilesResult.error || runsResult.error || cycleResult.error;
    const profiles = new Map((profilesResult.data || []).map((row) => [row.id, row]));
    const now = Date.now();
    const contacts = live.rows.filter((row) => seenInCompleteCycle(row, cycleResult.data?.metadata?.cycle_started_at)
      && (isDirection || isManagerCommercialSnapshot(row))).map((row) => {
      const signal = classifyDirectRead(row, { now, maxSyncedAgeMs: LIVE_FRESH_MS });
      const lastInbound = row.respond_last_inbound_at || null;
      const lastOutbound = row.respond_last_outbound_at || null;
      const lastMessageDirection = lastInbound && (!lastOutbound || lastInbound > lastOutbound)
        ? "entrante" : lastOutbound ? "saliente" : "desconocida";
      const assignee = profiles.get(row.mapped_profile_id);
      const fresh = isCurrentLiveSnapshot(row, now);
      return {
        contactId: row.respond_contact_id,
        contactName: row.metadata?.contact_name || null,
        assigneeId: assignee?.id || null,
        assigneeName: assignee?.full_name || (row.respond_assignee_email ? "Responsable no verificado" : "Sin asignar"),
        canIntervene: fresh && assignee?.role_id === "asesor" && assignee?.active === true,
        lastMessageDirection,
        lastMessageAt: lastMessageDirection === "entrante" ? lastInbound : lastOutbound,
        lastInboundAt: lastInbound,
        waitingSince: fresh && signal.status === "atencion_pendiente_verificada" ? row.respond_unanswered_since : null,
        status: signal.status,
        reason: signal.reason,
        nextAction: signal.status === "atencion_pendiente_verificada"
          ? "Revisar en Respond.io y responder si procede"
          : signal.status === "requiere_revision" ? "Confirmar vigencia y atención en Respond.io"
            : signal.status === "resuelto" ? "Ninguna por esta señal" : "Verificar datos y clasificación",
        checkedAt: row.respond_last_synced_at,
        respondDeepLink: respondInboxLink(row.respond_contact_id),
      };
    });
    const rank = { atencion_pendiente_verificada: 0, requiere_revision: 1, datos_insuficientes: 2, resuelto: 3 };
    contacts.sort((a, b) => (rank[a.status] ?? 4) - (rank[b.status] ?? 4)
      || String(b.lastMessageAt || "").localeCompare(String(a.lastMessageAt || "")));
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).json({ ok: true, mode: LIVE_MODE,
      lastCompleteCycleAt: cycleResult.data?.finished_at || null,
      lastRun: isDirection ? runsResult.data || null : runsResult.data ? {
        status: runsResult.data.status, started_at: runsResult.data.started_at, finished_at: runsResult.data.finished_at,
      } : null,
      total: contacts.length, fresh: contacts.filter((row) => isCurrentLiveSnapshot({ metadata: { sync_mode: LIVE_MODE }, respond_last_synced_at: row.checkedAt }, now)).length,
      truncated: live.truncated, contacts });
  } catch (error) {
    console.error("[respond-commercial-live-view]", error?.code || "read_error");
    return res.status(503).json({ ok: false, error: "Lectura comercial no disponible; no se interpreta como cero pendientes." });
  }
}

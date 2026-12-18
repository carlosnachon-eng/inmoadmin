import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase, respondInboxLink } from "../../../lib/ejecutivo/workCenter";
import { fetchRespondContact } from "../../../lib/ejecutivo/respondSync";
import { LIVE_FRESH_MS, LIVE_MODE, isCurrentLiveSnapshot } from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { normalizedMxPhone, uniqueClientPhoneCandidate } from "../../../lib/ejecutivo/respondOpportunityContext.mjs";

export const config = { maxDuration: 180 };
const CONTACT_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DECISIONS = new Set(["confirmed", "rejected", "pending"]);
const COLUMNS = "respond_contact_id,respond_conversation_status,respond_record_active,respond_blocked,respond_last_synced_at,sales_relevant,metadata";

function lastFour(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 4 ? `••••${digits.slice(-4)}` : "sin teléfono comparable";
}

async function adminSession(req, admin) {
  const token = authHeaderToken(req);
  if (!token) return { status: 401 };
  const scoped = getServerSupabase(token);
  const { data: { user }, error } = await scoped.auth.getUser();
  if (error || !user) return { status: 401 };
  const { data: profile, error: profileError } = await admin.from("profiles")
    .select("role_id,active").eq("id", user.id).maybeSingle();
  if (profileError) throw profileError;
  return profile?.active && profile.role_id === "admin" ? { user } : { status: 403 };
}

async function completeDirectory(admin) {
  const { data, error } = await admin.from("clientes").select("id,nombre,telefono").limit(1000);
  if (error) throw error;
  if (data.length >= 1000) throw new Error("client_directory_incomplete");
  return data;
}

async function currentCandidates(admin) {
  const { data: cycle, error: cycleError } = await admin.from("gv_respond_sync_runs")
    .select("metadata,started_at,finished_at").contains("metadata", { mode: LIVE_MODE })
    .eq("status", "completed").eq("coverage_complete", true)
    .order("finished_at", { ascending: false }).limit(1).maybeSingle();
  if (cycleError) throw cycleError;
  const started = cycle?.metadata?.cycle_started_at;
  if (!started || Date.now() - Date.parse(cycle.finished_at) > LIVE_FRESH_MS) return null;
  const { data, error } = await admin.from("gv_respond_contact_snapshots").select(COLUMNS)
    .contains("metadata", { sync_mode: LIVE_MODE, phone_match_status: "telefono_exacto_unico" })
    .eq("sales_relevant", true).eq("respond_conversation_status", "open")
    .eq("respond_record_active", true).eq("respond_blocked", false)
    .gte("respond_last_synced_at", started).order("respond_last_synced_at", { ascending: false }).limit(100);
  if (error) throw error;
  if (data.length >= 100) throw new Error("candidate_limit_exceeded");
  const { data: cycleRuns, error: runsError } = await admin.from("gv_respond_sync_runs").select("metadata")
    .contains("metadata", { mode: LIVE_MODE }).eq("status", "completed")
    .gte("started_at", started).lte("started_at", cycle.started_at).limit(30);
  if (runsError) throw runsError;
  const runs = (cycleRuns || []).filter((run) => run.metadata?.cycle_started_at === started);
  const auditedTotal = runs.length && runs.every((run) => run.metadata?.phone_audit?.statuses)
    ? runs.reduce((sum, run) => sum + (run.metadata.phone_audit.statuses.telefono_exacto_unico || 0), 0) : null;
  return { rows: data.filter((row) => isCurrentLiveSnapshot(row)), auditedTotal };
}

async function readRows(admin, snapshots, clients) {
  const ids = snapshots.map((row) => row.respond_contact_id);
  if (!ids.length) return [];
  const { data: decisions, error } = await admin.from("respond_cliente_review_links")
    .select("respond_contact_id,cliente_id,review_status,reviewed_at").in("respond_contact_id", ids);
  if (error) throw error;
  const byContact = new Map((decisions || []).map((item) => [item.respond_contact_id, item]));
  const rows = [];
  for (let index = 0; index < snapshots.length; index += 5) {
    const batch = snapshots.slice(index, index + 5);
    const results = await Promise.all(batch.map(async (snapshot) => {
      try {
        const contact = await fetchRespondContact(snapshot.respond_contact_id);
        if (String(contact.id) !== snapshot.respond_contact_id) throw new Error("contact_id_mismatch");
        const match = uniqueClientPhoneCandidate(contact, clients);
        const client = match.status === "telefono_exacto_unico" ? match.client : null;
        const decision = byContact.get(snapshot.respond_contact_id);
        const conflict = Boolean(decision && client && decision.cliente_id !== client.id);
        return {
          contactId: snapshot.respond_contact_id,
          respondName: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || snapshot.metadata?.contact_name || "Sin nombre",
          respondPhone: lastFour([contact.phone, contact.phoneNumber, contact.identifier].map(normalizedMxPhone).find(Boolean)),
          respondLink: respondInboxLink(snapshot.respond_contact_id), clientId: client?.id || null,
          clientName: client?.nombre || null, clientPhone: client ? lastFour(client.telefono) : null,
          status: conflict ? "conflict" : decision?.review_status || "pending",
          reviewedAt: decision?.reviewed_at || null,
          evidence: client ? "Teléfono exacto único; identidad aún requiere revisión humana" : "Coincidencia cambió; no confirmar",
          available: Boolean(client && !conflict),
        };
      } catch {
        return { contactId: snapshot.respond_contact_id, status: "unavailable", available: false,
          evidence: "Lectura de Respond.io no disponible; no equivale a rechazo" };
      }
    }));
    rows.push(...results);
  }
  return rows;
}

async function getReview(req, res, admin) {
  const candidates = await currentCandidates(admin);
  if (!candidates) return res.status(503).json({ ok: false, error: "No hay un ciclo completo reciente; no se muestran ceros como definitivos." });
  const clients = await completeDirectory(admin);
  const rows = await readRows(admin, candidates.rows, clients);
  const clientIds = [...new Set(rows.map((row) => row.clientId).filter(Boolean))];
  const [appointments, opportunities] = clientIds.length ? await Promise.all([
    admin.from("citas").select("id,cliente_id,estado,fecha_hora").in("cliente_id", clientIds).limit(1000),
    admin.from("gv_opportunities").select("id,cliente_id,stage,updated_at").in("cliente_id", clientIds).limit(1000),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (appointments.error || opportunities.error) throw appointments.error || opportunities.error;
  const contactIds = rows.map((row) => row.contactId);
  const [directAppointments, directOpportunities] = contactIds.length ? await Promise.all([
    admin.from("citas").select("respond_contact_id,cliente_id").in("respond_contact_id", contactIds).limit(100),
    admin.from("gv_opportunities").select("respond_contact_id,cliente_id").in("respond_contact_id", contactIds).limit(100),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (directAppointments.error || directOpportunities.error) throw directAppointments.error || directOpportunities.error;
  const direct = [...(directAppointments.data || []), ...(directOpportunities.data || [])];
  const enriched = rows.map((row) => ({ ...row,
    directRelationship: direct.some((item) => item.respond_contact_id === row.contactId && item.cliente_id === row.clientId),
    conflictingRelationship: direct.some((item) => item.respond_contact_id === row.contactId && item.cliente_id && item.cliente_id !== row.clientId),
    existingAppointments: row.clientId ? (appointments.data || []).filter((item) => item.cliente_id === row.clientId)
      .map((item) => ({ id: item.id, status: item.estado, at: item.fecha_hora })) : [],
    existingOpportunities: row.clientId ? (opportunities.data || []).filter((item) => item.cliente_id === row.clientId)
      .map((item) => ({ id: item.id, stage: item.stage, at: item.updated_at })) : [],
  }));
  for (const row of enriched) if (row.conflictingRelationship) { row.status = "conflict"; row.available = false; }
  return res.status(200).json({ ok: true, scope: "current_exact_unique_candidates", auditedTotal: candidates.auditedTotal,
    counts: { total: enriched.length, confirmed: enriched.filter((row) => row.status === "confirmed").length,
      rejected: enriched.filter((row) => row.status === "rejected").length,
      pending: enriched.filter((row) => row.status === "pending").length,
      unavailable: enriched.filter((row) => ["unavailable", "conflict"].includes(row.status)).length },
    readAt: new Date().toISOString(), rows: enriched });
}

async function postReview(req, res, admin, user) {
  const contactId = String(req.body?.contactId || "").trim();
  const clientId = String(req.body?.clientId || "").trim();
  const decision = String(req.body?.decision || "").trim();
  if (!CONTACT_ID.test(contactId) || !UUID.test(clientId) || !DECISIONS.has(decision)) {
    return res.status(400).json({ ok: false, error: "Decisión o identificadores inválidos." });
  }
  const { data: snapshot, error: snapshotError } = await admin.from("gv_respond_contact_snapshots")
    .select(COLUMNS).eq("respond_contact_id", contactId).maybeSingle();
  if (snapshotError) throw snapshotError;
  if (!snapshot?.sales_relevant || snapshot.respond_conversation_status !== "open" || !snapshot.respond_record_active
      || snapshot.respond_blocked || !isCurrentLiveSnapshot(snapshot)) {
    return res.status(409).json({ ok: false, error: "La conversación no tiene lectura comercial vigente." });
  }
  const [contact, clients, directAppointments, directOpportunities, prior] = await Promise.all([
    fetchRespondContact(contactId), completeDirectory(admin),
    admin.from("citas").select("id,cliente_id").eq("respond_contact_id", contactId).limit(2),
    admin.from("gv_opportunities").select("id,cliente_id").eq("respond_contact_id", contactId).limit(2),
    admin.from("respond_cliente_review_links").select("respond_contact_id,cliente_id,review_status,updated_at")
      .eq("respond_contact_id", contactId).maybeSingle(),
  ]);
  for (const result of [directAppointments, directOpportunities, prior]) if (result.error) throw result.error;
  if (String(contact.id) !== contactId) return res.status(409).json({ ok: false, error: "Contact ID cambió." });
  const match = uniqueClientPhoneCandidate(contact, clients);
  if (match.status !== "telefono_exacto_unico" || match.client?.id !== clientId) {
    return res.status(409).json({ ok: false, error: "La coincidencia exacta ya no es única o cambió." });
  }
  if (decision === "confirmed" && [...(directAppointments.data || []), ...(directOpportunities.data || [])]
    .some((item) => item.cliente_id && item.cliente_id !== clientId)) {
    return res.status(409).json({ ok: false, error: "Existe un vínculo comercial con otro cliente; requiere revisión." });
  }
  if (decision === "rejected" && [...(directAppointments.data || []), ...(directOpportunities.data || [])]
    .some((item) => item.cliente_id === clientId)) {
    return res.status(409).json({ ok: false, error: "El contacto ya tiene un vínculo directo con este cliente; revísalo antes de descartarlo." });
  }
  if (prior.data && prior.data.cliente_id !== clientId) {
    return res.status(409).json({ ok: false, error: "Existe una decisión previa para otro cliente; requiere revisión." });
  }
  const now = new Date().toISOString();
  const values = { cliente_id: clientId, review_status: decision, match_method: "exact_phone_unique",
    reviewed_by: user.id, reviewed_at: now, updated_at: now };
  if (prior.data) {
    const { data, error } = await admin.from("respond_cliente_review_links").update(values)
      .eq("respond_contact_id", contactId).eq("updated_at", prior.data.updated_at).select("respond_contact_id").maybeSingle();
    if (error) throw error;
    if (!data) return res.status(409).json({ ok: false, error: "La decisión cambió; actualiza la vista." });
  } else {
    const { error } = await admin.from("respond_cliente_review_links").insert({ respond_contact_id: contactId, ...values });
    if (error?.code === "23505") return res.status(409).json({ ok: false, error: "Otro usuario ya revisó el contacto; actualiza la vista." });
    if (error) throw error;
  }
  return res.status(200).json({ ok: true, decision });
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ ok: false });
  if (!authHeaderToken(req)) return res.status(401).json({ ok: false });
  try {
    assertSupabaseEnvironment();
    const admin = getAdminSupabase();
    const session = await adminSession(req, admin);
    if (session.status) return res.status(session.status).json({ ok: false });
    return req.method === "GET" ? await getReview(req, res, admin) : await postReview(req, res, admin, session.user);
  } catch (error) {
    console.error("[respond-client-review]", error?.code || "review_error");
    return res.status(503).json({ ok: false, error: "Revisión no disponible; no se modificaron otras relaciones comerciales." });
  }
}

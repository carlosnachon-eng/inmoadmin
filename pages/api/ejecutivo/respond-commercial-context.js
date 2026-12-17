import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase } from "../../../lib/ejecutivo/workCenter";
import { readRespondMessages } from "../../../lib/ejecutivo/respondSync";
import { classifyDirectRead } from "../../../lib/ejecutivo/respondFiveContactPilot.mjs";
import { LIVE_FRESH_MS, LIVE_MODE, isCurrentLiveSnapshot, seenInCompleteCycle } from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { chooseOpportunityEvidence, extractRespondOpportunityContext } from "../../../lib/ejecutivo/respondOpportunityContext.mjs";

export const config = { maxDuration: 180 };
const COLUMNS = "respond_contact_id,respond_conversation_status,respond_record_active,respond_blocked,respond_last_inbound_at,respond_unanswered_since,respond_last_synced_at,atn_servicio,atn_proxima_accion,atn_fecha_proxima_accion,ven_presupuesto_compra,ven_renta_mensual_objetivo,inm_zona,metadata";

async function eligibleSample(admin, now) {
  const cutoff = new Date(now - 7 * 86400_000).toISOString();
  const base = () => admin.from("gv_respond_contact_snapshots").select(COLUMNS)
    .contains("metadata", { sync_mode: LIVE_MODE }).eq("sales_relevant", true)
    .eq("respond_conversation_status", "open").eq("respond_record_active", true).eq("respond_blocked", false);
  const [pending, recent, cycle] = await Promise.all([
    base().not("respond_unanswered_since", "is", null).order("respond_unanswered_since", { ascending: true }).limit(30),
    base().gte("respond_last_inbound_at", cutoff).order("respond_last_inbound_at", { ascending: false }).limit(30),
    admin.from("gv_respond_sync_runs").select("metadata").contains("metadata", { mode: LIVE_MODE })
      .eq("coverage_complete", true).order("finished_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (pending.error || recent.error || cycle.error) throw pending.error || recent.error || cycle.error;
  const current = (row) => isCurrentLiveSnapshot(row, now)
    && seenInCompleteCycle(row, cycle.data?.metadata?.cycle_started_at);
  const verified = (row) => current(row)
    && classifyDirectRead(row, { now, maxSyncedAgeMs: LIVE_FRESH_MS }).status === "atencion_pendiente_verificada";
  const sample = [...(pending.data || []).filter(verified).slice(0, 16), ...(recent.data || []).filter(current)];
  return [...new Map(sample.map((row) => [row.respond_contact_id, row])).values()].slice(0, 20);
}

async function lookup(admin, table, columns, field, values) {
  if (!values.length) return [];
  const { data, error } = await admin.from(table).select(columns).in(field, values).limit(100);
  if (error) throw error;
  return data || [];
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
      .select("role_id,active").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.active || profile.role_id !== "admin") return res.status(403).json({ ok: false });
    const now = Date.now();
    const sample = await eligibleSample(admin, now);
    const ids = sample.map((row) => row.respond_contact_id);
    const extracted = [];
    for (const row of sample) {
      try {
        const { messages, pagesRead } = await readRespondMessages(row.respond_contact_id, 1);
        extracted.push({ row, pagesRead, context: extractRespondOpportunityContext(messages, now), error: false });
      } catch {
        extracted.push({ row, pagesRead: 0, context: null, error: true });
      }
    }
    const codes = [...new Set(extracted.map((item) => item.context?.propertyCode).filter(Boolean))];
    const [properties, appointments, opportunities] = await Promise.all([
      lookup(admin, "propiedades", "id,public_id,titulo,operacion,precio,moneda,status,colonia,ciudad", "public_id", codes),
      lookup(admin, "citas", "id,respond_contact_id,propiedad_id,estado,fecha_hora", "respond_contact_id", ids),
      lookup(admin, "gv_opportunities", "id,respond_contact_id,propiedad_id,stage,operation_type,next_action,next_action_at,updated_at", "respond_contact_id", ids),
    ]);
    const linkedIds = [...new Set([...appointments, ...opportunities].map((row) => row.propiedad_id).filter(Boolean))];
    const linkedProperties = await lookup(admin, "propiedades", "id,public_id,titulo,operacion,precio,moneda,status,colonia,ciudad", "id", linkedIds);
    const propertyByCode = new Map(properties.filter((row) => row.status === "published").map((row) => [row.public_id, row]));
    const appointmentByContact = new Map(appointments.sort((a, b) => String(a.fecha_hora).localeCompare(String(b.fecha_hora))).map((row) => [row.respond_contact_id, row]));
    const opportunityByContact = new Map(opportunities.sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at))).map((row) => [row.respond_contact_id, row]));
    const propertyById = new Map([...properties, ...linkedProperties].filter((row) => row.status === "published").map((row) => [row.id, row]));
    const contacts = extracted.map(({ row, pagesRead, context, error }) => {
      const appointment = appointmentByContact.get(row.respond_contact_id) || null;
      const opportunity = opportunityByContact.get(row.respond_contact_id) || null;
      const property = propertyByCode.get(context?.propertyCode) || propertyById.get(opportunity?.propiedad_id || appointment?.propiedad_id) || null;
      const evidence = chooseOpportunityEvidence({ snapshot: row, context, property, opportunity, appointment });
      return { contactId: row.respond_contact_id, readAt: new Date(now).toISOString(), sourceUpdatedAt: row.respond_last_synced_at,
        coverage: error ? "lectura_no_disponible" : pagesRead === 1 ? "primera_pagina_reciente" : "sin_mensajes",
        reviewedMessages: context?.reviewedMessages || 0, observedAt: context?.observedAt || null,
        intent: evidence.intent, property: property?.status === "published" ? { code: property.public_id, title: property.titulo, source: context?.propertyCode === property.public_id ? "codigo_en_mensaje" : "registro_inmoadmin" } : null,
        propertyCodeUnverified: context?.propertyCode && !property ? context.propertyCode : null,
        zone: evidence.zone, budget: evidence.budget, stage: evidence.stage, nextAction: evidence.nextAction,
        followUpAt: evidence.followUpAt, appointment: appointment ? { id: appointment.id, status: appointment.estado, at: appointment.fecha_hora } : null,
        opportunity: opportunity ? { id: opportunity.id, stage: opportunity.stage } : null };
    });
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).json({ ok: true, scope: "muestra_reciente", sampled: contacts.length, maxContacts: 20, readAt: new Date(now).toISOString(), contacts });
  } catch (error) {
    console.error("[respond-commercial-context]", error?.code || "context_read_error");
    return res.status(503).json({ ok: false, error: "Contexto comercial no disponible; no implica ausencia de oportunidades." });
  }
}

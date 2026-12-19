import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase } from "../../../lib/ejecutivo/workCenter";
import { fetchRespondContact, readRespondMessages } from "../../../lib/ejecutivo/respondSync";
import { classifyDirectRead } from "../../../lib/ejecutivo/respondFiveContactPilot.mjs";
import { LIVE_FRESH_MS, LIVE_MODE, isCurrentLiveSnapshot, seenInCompleteCycle } from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { chooseOpportunityEvidence, extractRespondOpportunityContext, uniqueClientPhoneCandidate } from "../../../lib/ejecutivo/respondOpportunityContext.mjs";
import { canReadCurrentCommercialView, isManagerCommercialSnapshot } from "../../../lib/ejecutivo/managerCommercialView.mjs";

export const config = { maxDuration: 180 };
const COLUMNS = "respond_contact_id,mapped_profile_id,respond_conversation_status,respond_record_active,respond_blocked,respond_last_inbound_at,respond_unanswered_since,respond_last_synced_at,sales_relevant,atn_area,atn_servicio,atn_proxima_accion,atn_fecha_proxima_accion,ven_presupuesto_compra,ven_renta_mensual_objetivo,inm_zona,metadata";

async function eligibleSample(admin, now, isDirection) {
  const cutoff = new Date(now - 7 * 86400_000).toISOString();
  const base = () => admin.from("gv_respond_contact_snapshots").select(COLUMNS)
    .contains("metadata", { sync_mode: LIVE_MODE }).eq("sales_relevant", true)
    .eq("respond_conversation_status", "open").eq("respond_record_active", true).eq("respond_blocked", false);
  const [pending, recent, cycle] = await Promise.all([
    base().not("respond_unanswered_since", "is", null).order("respond_unanswered_since", { ascending: true }).limit(30),
    base().gte("respond_last_inbound_at", cutoff).order("respond_last_inbound_at", { ascending: false }).limit(30),
    admin.from("gv_respond_sync_runs").select("metadata,started_at,finished_at").contains("metadata", { mode: LIVE_MODE })
      .eq("coverage_complete", true).order("finished_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (pending.error || recent.error || cycle.error) throw pending.error || recent.error || cycle.error;
  const cycleStart = cycle.data?.metadata?.cycle_started_at;
  const current = (row) => isCurrentLiveSnapshot(row, now)
    && seenInCompleteCycle(row, cycleStart);
  const verified = (row) => current(row)
    && classifyDirectRead(row, { now, maxSyncedAgeMs: LIVE_FRESH_MS }).status === "atencion_pendiente_verificada";
  let candidates = [];
  let globalCandidateCount = null;
  if (isDirection && cycleStart && cycle.data?.finished_at && now - Date.parse(cycle.data.finished_at) <= LIVE_FRESH_MS) {
    const [candidateRead, cycleRuns] = await Promise.all([
      base().contains("metadata", { phone_match_status: "telefono_exacto_unico" })
        .gte("respond_last_synced_at", cycleStart).order("respond_last_synced_at", { ascending: false }).limit(20),
      admin.from("gv_respond_sync_runs").select("metadata")
        .contains("metadata", { mode: LIVE_MODE }).eq("status", "completed")
        .gte("started_at", cycleStart).lte("started_at", cycle.data.started_at).limit(30),
    ]);
    if (candidateRead.error || cycleRuns.error) throw candidateRead.error || cycleRuns.error;
    candidates = (candidateRead.data || []).filter(current);
    const runs = (cycleRuns.data || []).filter((run) => run.metadata?.cycle_started_at === cycleStart);
    if (runs.length && runs.every((run) => run.metadata?.phone_audit?.statuses)) {
      globalCandidateCount = runs.reduce((sum, run) => sum + (run.metadata.phone_audit.statuses.telefono_exacto_unico || 0), 0);
    }
  }
  const inScope = (row) => isDirection || isManagerCommercialSnapshot(row);
  const firstPending = (pending.data || []).filter((row) => verified(row) && inScope(row)).slice(0, 10);
  const pendingIds = new Set(firstPending.map((row) => row.respond_contact_id));
  const firstCandidates = candidates.filter((row) => !pendingIds.has(row.respond_contact_id)).slice(0, 10);
  const sample = [...firstPending, ...firstCandidates, ...(recent.data || []).filter((row) => current(row) && inScope(row))];
  return { sample: [...new Map(sample.map((row) => [row.respond_contact_id, row])).values()].slice(0, 20), globalCandidateCount };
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
    if (!canReadCurrentCommercialView(profile)) return res.status(403).json({ ok: false });
    const isDirection = profile.role_id === "admin";
    const now = Date.now();
    const { sample, globalCandidateCount } = await eligibleSample(admin, now, isDirection);
    const ids = sample.map((row) => row.respond_contact_id);
    const { data: clients, error: clientsError } = isDirection ? await admin.from("clientes")
      .select("id,nombre,telefono,asesor_id").limit(1000) : { data: [], error: null };
    if (clientsError) throw clientsError;
    // 1,000 is a hard safety ceiling, not a silent partial index of identities.
    const clientDirectoryComplete = (clients || []).length < 1000;
    const extracted = [];
    for (const row of sample) {
      try {
        const contact = await fetchRespondContact(row.respond_contact_id);
        const messageRead = await readRespondMessages(row.respond_contact_id, 1);
        if (String(contact.id) !== String(row.respond_contact_id)) throw new Error("contact_id_mismatch");
        const candidate = isDirection && clientDirectoryComplete ? uniqueClientPhoneCandidate(contact, clients) : { status: "no_consultado", client: null };
        extracted.push({ row, pagesRead: messageRead.pagesRead,
          context: extractRespondOpportunityContext(messageRead.messages, now), candidate, error: false });
      } catch {
        extracted.push({ row, pagesRead: 0, context: null, candidate: null, error: true });
      }
    }
    const codes = [...new Set(extracted.map((item) => item.context?.propertyCode).filter(Boolean))];
    if (!isDirection) {
      const properties = await lookup(admin, "propiedades", "id,public_id,titulo,status", "public_id", codes);
      const propertyByCode = new Map(properties.filter((row) => row.status === "published").map((row) => [row.public_id, row]));
      const contacts = extracted.map(({ row, pagesRead, context, error }) => {
        const property = propertyByCode.get(context?.propertyCode) || null;
        const evidence = chooseOpportunityEvidence({ snapshot: row, context, property });
        return { contactId: row.respond_contact_id, readAt: new Date(now).toISOString(), sourceUpdatedAt: row.respond_last_synced_at,
          coverage: error ? "lectura_no_disponible" : pagesRead === 1 ? "primera_pagina_reciente" : "sin_mensajes",
          reviewedMessages: context?.reviewedMessages || 0, observedAt: context?.observedAt || null,
          intent: evidence.intent, property: property ? { code: property.public_id, title: property.titulo, source: "codigo_en_mensaje" } : null,
          propertyCodeUnverified: context?.propertyCode && !property ? context.propertyCode : null,
          zone: evidence.zone, budget: evidence.budget, stage: evidence.stage, nextAction: evidence.nextAction,
          followUpAt: evidence.followUpAt, appointment: null, opportunity: null, client: null, candidate: null,
          relatedAppointments: [], relatedOpportunities: [], relatedFollowups: [], closure: null };
      });
      res.setHeader("Cache-Control", "private, no-store");
      return res.status(200).json({ ok: true, scope: "muestra_comercial_sin_identidades", sampled: contacts.length,
        maxContacts: 20, globalCandidateCount: null, verifiedClientLinks: null, candidateClientLinks: null,
        verifiedAppointments: null, verifiedOpportunities: null, verifiedClosures: null,
        readAt: new Date(now).toISOString(), contacts });
    }
    const [properties, appointments, opportunities, identityReviews] = await Promise.all([
      lookup(admin, "propiedades", "id,public_id,titulo,operacion,precio,moneda,status,colonia,ciudad", "public_id", codes),
      lookup(admin, "citas", "id,respond_contact_id,cliente_id,propiedad_id,source_opportunity_id,estado,fecha_hora,asesor_id", "respond_contact_id", ids),
      lookup(admin, "gv_opportunities", "id,respond_contact_id,cliente_id,propiedad_id,asesor_id,cierre_id,stage,operation_type,next_action,next_action_at,updated_at", "respond_contact_id", ids),
      lookup(admin, "respond_cliente_review_links", "respond_contact_id,cliente_id,review_status", "respond_contact_id", ids),
    ]);
    const reviewByContact = new Map(identityReviews.map((item) => [item.respond_contact_id, item]));
    const candidateClientIds = [...new Set(extracted.map((item) => item.candidate?.client?.id).filter(Boolean))];
    const relatedClientIds = [...new Set([...candidateClientIds, ...identityReviews.filter((item) => item.review_status === "confirmed").map((item) => item.cliente_id),
      ...appointments.map((item) => item.cliente_id), ...opportunities.map((item) => item.cliente_id)].filter(Boolean))];
    const [candidateAppointments, candidateOpportunities, followups] = await Promise.all([
      lookup(admin, "citas", "id,respond_contact_id,cliente_id,propiedad_id,source_opportunity_id,estado,fecha_hora,asesor_id", "cliente_id", relatedClientIds),
      lookup(admin, "gv_opportunities", "id,respond_contact_id,cliente_id,propiedad_id,asesor_id,cierre_id,stage,operation_type,next_action,next_action_at,updated_at", "cliente_id", relatedClientIds),
      lookup(admin, "seguimientos_cliente", "id,cliente_id,asesor_id,tipo,created_at", "cliente_id", relatedClientIds),
    ]);
    const allAppointments = [...new Map([...appointments, ...candidateAppointments].map((row) => [row.id, row])).values()];
    const allOpportunities = [...new Map([...opportunities, ...candidateOpportunities].map((row) => [row.id, row])).values()];
    const linkedIds = [...new Set([...allAppointments, ...allOpportunities].map((row) => row.propiedad_id).filter(Boolean))];
    const linkedProperties = await lookup(admin, "propiedades", "id,public_id,titulo,operacion,precio,moneda,status,colonia,ciudad", "id", linkedIds);
    const closureIds = [...new Set(allOpportunities.map((row) => row.cierre_id).filter(Boolean))];
    const closures = await lookup(admin, "cierres", "id,propiedad_id,fecha_cierre,estado,operation_type_structured", "id", closureIds);
    const closureById = new Map(closures.map((row) => [row.id, row]));
    const clientById = new Map((clients || []).map((row) => [row.id, row]));
    const propertyByCode = new Map(properties.filter((row) => row.status === "published").map((row) => [row.public_id, row]));
    const appointmentByContact = new Map(appointments.sort((a, b) => String(a.fecha_hora).localeCompare(String(b.fecha_hora))).map((row) => [row.respond_contact_id, row]));
    const opportunityByContact = new Map(opportunities.sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at))).map((row) => [row.respond_contact_id, row]));
    const propertyById = new Map([...properties, ...linkedProperties].filter((row) => row.status === "published").map((row) => [row.id, row]));
    const contacts = extracted.map(({ row, pagesRead, context, candidate, error }) => {
      const appointment = appointmentByContact.get(row.respond_contact_id) || null;
      const opportunity = opportunityByContact.get(row.respond_contact_id) || null;
      const directClientIds = [...new Set([appointment?.cliente_id, opportunity?.cliente_id].filter(Boolean))];
      const review = reviewByContact.get(row.respond_contact_id);
      const confirmedClientId = review?.review_status === "confirmed" ? review.cliente_id : null;
      const verifiedIds = [...new Set([...directClientIds, confirmedClientId].filter(Boolean))];
      const phoneConflict = Boolean(confirmedClientId && candidate?.status === "telefono_exacto_unico"
        && candidate.client?.id !== confirmedClientId);
      const clientConflict = verifiedIds.length > 1 || phoneConflict;
      const verifiedClient = !clientConflict && verifiedIds.length === 1 ? clientById.get(verifiedIds[0]) || null : null;
      const candidateClient = !verifiedClient && !clientConflict && review?.review_status !== "rejected" ? candidate?.client || null : null;
      const relatedAppointments = verifiedClient ? allAppointments.filter((item) => item.cliente_id === verifiedClient.id) : [];
      const relatedOpportunities = verifiedClient ? allOpportunities.filter((item) => item.cliente_id === verifiedClient.id) : [];
      const relatedFollowups = verifiedClient ? followups.filter((item) => item.cliente_id === verifiedClient.id)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) : [];
      const candidateAppointmentCount = candidateClient ? candidateAppointments.filter((item) => item.cliente_id === candidateClient.id).length : 0;
      const candidateOpportunityCount = candidateClient ? candidateOpportunities.filter((item) => item.cliente_id === candidateClient.id).length : 0;
      const closure = opportunity?.cierre_id ? closureById.get(opportunity.cierre_id) || null : null;
      const property = propertyByCode.get(context?.propertyCode) || propertyById.get(opportunity?.propiedad_id || appointment?.propiedad_id) || null;
      const evidence = chooseOpportunityEvidence({ snapshot: row, context, property, opportunity, appointment });
      return { contactId: row.respond_contact_id, readAt: new Date(now).toISOString(), sourceUpdatedAt: row.respond_last_synced_at,
        coverage: error ? "lectura_no_disponible" : pagesRead === 1 ? "primera_pagina_reciente" : "sin_mensajes",
        reviewedMessages: context?.reviewedMessages || 0, observedAt: context?.observedAt || null,
        intent: evidence.intent, property: property?.status === "published" ? { code: property.public_id, title: property.titulo, source: context?.propertyCode === property.public_id ? "codigo_en_mensaje" : "registro_inmoadmin" } : null,
        propertyCodeUnverified: context?.propertyCode && !property ? context.propertyCode : null,
        zone: evidence.zone, budget: evidence.budget, stage: evidence.stage, nextAction: evidence.nextAction,
        followUpAt: evidence.followUpAt, appointment: appointment ? { id: appointment.id, status: appointment.estado, at: appointment.fecha_hora } : null,
        opportunity: opportunity ? { id: opportunity.id, stage: opportunity.stage, advisorId: opportunity.asesor_id } : null,
        client: verifiedClient ? { id: verifiedClient.id, name: verifiedClient.nombre, source: confirmedClientId ? "identidad_confirmada_direccion" : "id_en_cita_u_oportunidad", certainty: "registrado" } : null,
        clientConflict,
        candidate: candidateClient ? { clientId: candidateClient.id, name: candidateClient.nombre,
          match: "telefono_exacto_unico_sin_confirmar", appointmentCount: candidateAppointmentCount,
          opportunityCount: candidateOpportunityCount } : null,
        candidateStatus: candidate?.status || (error ? "lectura_no_disponible" : "sin_candidato"),
        relatedAppointments: relatedAppointments.slice(0, 5).map((item) => ({ id: item.id, status: item.estado, at: item.fecha_hora,
          sameProperty: Boolean(property?.id && item.propiedad_id === property.id), linkedToOpportunity: Boolean(opportunity?.id && item.source_opportunity_id === opportunity.id) })),
        relatedOpportunities: relatedOpportunities.slice(0, 5).map((item) => ({ id: item.id, stage: item.stage, at: item.updated_at })),
        relatedFollowups: relatedFollowups.slice(0, 5).map((item) => ({ id: item.id, type: item.tipo, at: item.created_at })),
        closure: closure ? { id: closure.id, status: closure.estado, at: closure.fecha_cierre,
          source: "cierre_id_en_oportunidad" } : null };
    });
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).json({ ok: true, scope: "muestra_reciente", sampled: contacts.length, maxContacts: 20,
      globalCandidateCount,
      verifiedClientLinks: contacts.filter((item) => item.client).length,
      candidateClientLinks: contacts.filter((item) => item.candidate).length,
      verifiedAppointments: contacts.filter((item) => item.appointment).length,
      verifiedOpportunities: contacts.filter((item) => item.opportunity).length,
      verifiedClosures: contacts.filter((item) => item.closure).length,
      readAt: new Date(now).toISOString(), contacts });
  } catch (error) {
    console.error("[respond-commercial-context]", error?.code || "context_read_error");
    return res.status(503).json({ ok: false, error: "Contexto comercial no disponible; no implica ausencia de oportunidades." });
  }
}

export const HISTORICAL_INTERVENTION_CUTOFF = "2026-10-11T23:51:19Z";

export function recoveryNotBefore(env = process.env) {
  const dev = env.SUPABASE_ENVIRONMENT === "dev"
    && ["development", "preview"].includes(env.VERCEL_ENV);
  const production = env.VERCEL_ENV === "production"
    && env.RESPOND_RECOVERY_DIRECTION_ONLY === "true"
    && env.NEXT_PUBLIC_SUPABASE_URL === "https://bnzrnizrmonjxlktbhlp.supabase.co";
  if (!dev && !production) throw new Error("recovery_environment_not_authorized");
  const raw = env.RESPOND_RECOVERY_NOT_BEFORE;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(raw || "")
      || !Number.isFinite(Date.parse(raw)) || Date.parse(raw) > Date.now()) {
    throw new Error("recovery_not_before_required");
  }
  return new Date(raw).toISOString();
}

export function recoveryReadEnabled(env = process.env) {
  try {
    if (env.RESPOND_RECOVERY_READ_ENABLED !== "true") return false;
    recoveryNotBefore(env);
    if (env.VERCEL_ENV === "production") recoveryPilotContactIds(env);
    return true;
  } catch { return false; }
}

export function recoveryPilotContactIds(env = process.env) {
  recoveryNotBefore(env);
  if (env.RESPOND_RECOVERY_PILOT_ENABLED !== "true") throw new Error("recovery_pilot_disabled");
  let ids;
  try { ids = JSON.parse(env.RESPOND_RECOVERY_CONTACT_IDS || ""); }
  catch { throw new Error("recovery_contact_ids_required"); }
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 10
      || ids.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id))
      || new Set(ids).size !== ids.length) throw new Error("recovery_contact_ids_invalid");
  return ids;
}

export function classifyRecoverySnapshot(snapshot, { notBefore, now = Date.now(), maxAgeMs = 30 * 60_000 } = {}) {
  const synced = Date.parse(snapshot?.respond_last_synced_at || "");
  const boundary = Date.parse(notBefore || "");
  if (!Number.isFinite(synced) || !Number.isFinite(boundary) || synced < boundary
      || now - synced > maxAgeMs || synced > now + 60_000) return { status: "datos_insuficientes", reason: "Snapshot fuera de cobertura actual." };
  if (snapshot?.respond_conversation_status !== "open" || snapshot?.respond_blocked || snapshot?.respond_record_active === false)
    return { status: "resuelta", reason: "Conversación cerrada, bloqueada o inactiva." };
  const inbound = Date.parse(snapshot.respond_unanswered_since || "");
  const human = Date.parse(snapshot.respond_last_human_outbound_at || "");
  if (!Number.isFinite(inbound)) return { status: "resuelta", reason: "No hay mensaje entrante pendiente en la cobertura consultada." };
  if (Number.isFinite(human) && human >= inbound) return { status: "resuelta", reason: "Respuesta humana posterior observada." };
  if (inbound < boundary || snapshot.metadata?.unanswered_state !== "waiting_inbound"
      || !Number.isInteger(snapshot.metadata?.message_pages_read) || snapshot.metadata.message_pages_read < 1)
    return { status: "datos_insuficientes", reason: "No se acreditó el estado actual del mensaje." };
  if (!snapshot.mapped_profile_id) return { status: "requiere_revision", reason: "Mensaje entrante sin responsable humano verificado." };
  return { status: "atencion_pendiente_verificada", reason: "Mensaje entrante posterior al corte; no se observó respuesta humana posterior en la cobertura consultada." };
}

export function currentSalesEdges(edges, today) {
  return (edges || []).filter((edge) => edge.active === true
    && edge.scope === "ventas"
    && typeof edge.starts_on === "string" && edge.starts_on <= today
    && (!edge.ends_on || edge.ends_on >= today));
}

// Management only sees conversations whose current service explicitly identifies
// a sales or rental need. Unknown service means unknown scope, not zero activity.
export function isVerifiedSalesRentalSnapshot(snapshot) {
  const fold = (value) => String(value || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const area = fold(snapshot?.atn_area);
  const service = fold(snapshot?.atn_servicio);
  return snapshot?.sales_relevant === true
    && (area === "" || area === "ventas")
    && !/administr|condomin|inmoadmin/.test(service)
    && /venta|vender|compra|comprar|renta|rentar|arrend/.test(service);
}

// A manager must not receive a manual opportunity merely because its advisor
// belongs to Sales. An explicit service or the linked property's operation is
// required; ambiguous records stay with admin until classified.
export function isVerifiedSalesRentalOpportunity(opportunity) {
  const fold = (value) => String(value || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const metadata = opportunity?.respond_metadata || {};
  const area = fold(metadata.atn_area);
  const service = fold(metadata.atn_servicio);
  const operation = fold(opportunity?.propiedades?.operacion);
  const allowed = (value) => /venta|vender|compra|comprar|renta|rentar|arrend|^sale$|^rental$/.test(value);
  const excluded = (value) => /administr|condomin|inmoadmin/.test(value);
  if ((area && area !== "ventas") || excluded(service) || excluded(operation)) return false;
  if (service) return allowed(service);
  return allowed(operation);
}

export function isVerifiedSalesRentalIntervention(intervention, opportunityIds) {
  const id = intervention?.indicators?.opportunityId
    || String(intervention?.indicators?.contextKey || "").match(/^opportunity:([^:]+):/)?.[1];
  return Boolean(id && opportunityIds.has(String(id)));
}

export function scopeVerifiedSalesRentalManagementData({ opportunities = [], citas = [], interventions = [], snapshots = [] } = {}) {
  const visibleOpportunities = opportunities.filter(isVerifiedSalesRentalOpportunity);
  const opportunityIds = new Set(visibleOpportunities.map((item) => String(item.id)));
  const contactIds = new Set(snapshots.filter(isVerifiedSalesRentalSnapshot).map((item) => String(item.respond_contact_id)));
  return {
    opportunities: visibleOpportunities,
    citas: citas.filter((item) => item.source_opportunity_id && opportunityIds.has(String(item.source_opportunity_id))),
    interventions: interventions.filter((item) => isVerifiedSalesRentalIntervention(item, opportunityIds)
      || (item.indicators?.respondContactId && contactIds.has(String(item.indicators.respondContactId)))),
  };
}

export function isHistoricalIntervention(row) {
  const created = Date.parse(row?.created_at || "");
  return Number.isFinite(created) && created < Date.parse(HISTORICAL_INTERVENTION_CUTOFF);
}

// Triage for the existing work list. A commercial risk is not an advisor violation.
// Management review needs both an explicit overdue action and commercial risk;
// the 24-hour margin avoids escalating ordinary same-day follow-up.
export function classifyCommercialAttention(item, { now = Date.now() } = {}) {
  const types = new Set(item?.types || [item?.type]);
  const dueAt = Date.parse(item?.dueAt || "");
  const overdueHours = Number.isFinite(dueAt) ? (now - dueAt) / 36e5 : null;
  const exactDueTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(item?.dueAt || "");
  const highRisk = ["alto", "critico"].includes(item?.risk);
  const opportunity = Boolean(item?.opportunityId || types.has("oportunidad"));

  if (opportunity && types.has("vencido") && highRisk && exactDueTime && overdueHours >= 24) {
    return {
      kind: "gerencia", label: "Revisión gerencial",
      explanation: "Acción formal vencida más de 24 h y riesgo comercial documentado. Revisar apoyo necesario; no implica incumplimiento.",
    };
  }
  if (opportunity && (highRisk || types.has("vencido") || types.has("hoy"))) {
    return {
      kind: "impulso", label: "Impulso comercial",
      explanation: "Oportunidad con acción o riesgo comercial; corresponde impulsar el siguiente paso, sin atribuir falta al asesor.",
    };
  }
  return {
    kind: "asesor", label: "Seguimiento del asesor",
    explanation: item?.recoveryStatus === "datos_insuficientes"
      ? "Cobertura insuficiente: verificar antes de concluir que existe un pendiente."
      : "Atención operativa ordinaria; no hay evidencia suficiente para intervención gerencial.",
  };
}

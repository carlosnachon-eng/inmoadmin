export const FIVE_CONTACT_IDS = Object.freeze([
  "604399473", "604168717", "603993595", "603766228", "603813886",
]);

const MAX_VERIFIED_PENDING_AGE_MS = 72 * 60 * 60 * 1000;

export function fiveContactPilotEnabled(env = process.env) {
  const production = env.VERCEL_ENV === "production"
    && env.NEXT_PUBLIC_SUPABASE_URL === "https://bnzrnizrmonjxlktbhlp.supabase.co";
  const dev = env.RESPOND_FIVE_CONTACT_READ_ENABLED === "true"
    && env.SUPABASE_ENVIRONMENT === "dev"
    && ["development", "preview"].includes(env.VERCEL_ENV)
    && env.NEXT_PUBLIC_SUPABASE_URL === "https://hjfwjnejbcpmknvfpdcq.supabase.co";
  return (production || dev) && Boolean(env.RESPOND_IO_TOKEN || env.RESPOND_IO_API_TOKEN);
}

export function classifyDirectRead(snapshot, { now = Date.now(), maxSyncedAgeMs = 15 * 60_000 } = {}) {
  const synced = Date.parse(snapshot?.respond_last_synced_at || "");
  if (!Number.isFinite(synced) || synced > now || now - synced > maxSyncedAgeMs
      || snapshot?.metadata?.message_pages_read < 1) {
    return { status: "datos_insuficientes", reason: "No hay lectura reciente y fechada de mensajes." };
  }
  if (snapshot.respond_blocked || snapshot.respond_record_active === false
      || snapshot.respond_conversation_status !== "open") {
    return { status: "resuelto", reason: "La conversación no está abierta o el contacto no está activo." };
  }
  const state = snapshot.metadata?.unanswered_state;
  if (state === "answered_outbound") {
    const outbound = Date.parse(snapshot.respond_last_outbound_at || "");
    const human = Date.parse(snapshot.respond_last_human_outbound_at || "");
    return Number.isFinite(human) && Number.isFinite(outbound) && human >= outbound
      ? { status: "resuelto", reason: "El último mensaje verificable fue una respuesta humana." }
      : { status: "requiere_revision", reason: "Se observó respuesta saliente, pero no se verificó atención humana." };
  }
  const inbound = Date.parse(snapshot.respond_unanswered_since || "");
  if (state !== "waiting_inbound" || !Number.isFinite(inbound)) {
    return { status: "datos_insuficientes", reason: "No se pudo establecer el último mensaje relevante." };
  }
  if (now - inbound > MAX_VERIFIED_PENDING_AGE_MS || inbound > now + 60_000) {
    return { status: "requiere_revision", reason: "El último entrante es antiguo; confirmar en Respond.io antes de tratarlo como pendiente actual." };
  }
  const human = Date.parse(snapshot.respond_last_human_outbound_at || "");
  if (Number.isFinite(human) && human >= inbound) {
    return { status: "resuelto", reason: "Hay respuesta humana posterior verificable." };
  }
  return { status: "atencion_pendiente_verificada", reason: "Último mensaje entrante reciente, sin respuesta posterior observada en la lectura actual." };
}

export async function readFiveContacts({ fetchContact, readMessages, buildSnapshot, profiles, now = Date.now() }) {
  const results = [];
  for (const id of FIVE_CONTACT_IDS) {
    try {
      const contact = await fetchContact(id);
      if (String(contact?.id) !== id) throw new Error("contact_id_mismatch");
      const { messages, pagesRead } = await readMessages(id, 1);
      const snapshot = buildSnapshot({ contact, messages, profiles, messagePagesRead: pagesRead });
      const signal = classifyDirectRead(snapshot, { now });
      const lastInbound = snapshot.respond_last_inbound_at || null;
      const lastOutbound = snapshot.respond_last_outbound_at || null;
      const lastMessageDirection = lastInbound && (!lastOutbound || lastInbound > lastOutbound)
        ? "entrante" : lastOutbound ? "saliente" : "desconocida";
      const lastMessageAt = lastMessageDirection === "entrante" ? lastInbound : lastOutbound;
      const explicitAdministration = /administr|condomin|inmoadmin/i.test(String(snapshot.atn_servicio || ""))
        || (snapshot.atn_area && String(snapshot.atn_area).trim().toLowerCase() !== "ventas");
      const inSalesScope = !explicitAdministration;
      const mappedAssignee = profiles.find((profile) => profile.id === snapshot.mapped_profile_id);
      results.push({
        contactId: id,
        contactName: inSalesScope ? snapshot.metadata?.contact_name || contact.name || contact.fullName || null : null,
        assigneeProfileId: snapshot.mapped_profile_id,
        assigneeName: contact.assignee?.name || contact.assignee?.fullName || mappedAssignee?.full_name || null,
        salesRelevant: inSalesScope,
        conversationStatus: snapshot.respond_conversation_status,
        lastMessageAt,
        lastMessageDirection,
        lastInboundAt: lastInbound,
        waitingSince: inSalesScope && signal.status === "atencion_pendiente_verificada" ? snapshot.respond_unanswered_since : null,
        status: inSalesScope ? signal.status : "datos_insuficientes",
        reason: inSalesScope ? signal.reason : "El servicio actual no corresponde a Ventas/Rentas.",
        checkedAt: snapshot.respond_last_synced_at,
      });
    } catch {
      results.push({ contactId: id, status: "datos_insuficientes", reason: "La lectura GET falló; revisar conexión sin inferir ausencia de atención.", checkedAt: null });
    }
  }
  return results;
}

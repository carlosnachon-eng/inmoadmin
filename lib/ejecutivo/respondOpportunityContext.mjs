const DAY_MS = 24 * 60 * 60 * 1000;
const PUBLIC_CODE = /\bEMP-[A-Z0-9]{5,16}\b/i;

export function normalizedMxPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 10) return `52${digits}`;
  if (digits.length === 12 && digits.startsWith("52")) return digits;
  if (digits.length === 13 && digits.startsWith("521")) return `52${digits.slice(3)}`;
  return null;
}

export function uniqueClientPhoneCandidate(respondContact, clients) {
  const phone = [respondContact?.phone, respondContact?.phoneNumber, respondContact?.identifier]
    .map(normalizedMxPhone).find(Boolean);
  if (!phone) return { status: "sin_telefono_comparable", client: null };
  const matches = (clients || []).filter((client) => normalizedMxPhone(client.telefono) === phone);
  return matches.length === 1 ? { status: "telefono_exacto_unico", client: matches[0] }
    : { status: matches.length > 1 ? "telefono_ambiguo" : "sin_cliente_coincidente", client: null };
}

// Aggregate diagnostics only: never return the phone, a client, or a Contact ID.
export function phoneMatchDiagnostic(respondContact, clients) {
  const fields = [
    ["phone", respondContact?.phone],
    ["phoneNumber", respondContact?.phoneNumber],
    ["identifier", respondContact?.identifier],
  ];
  const selected = fields.find(([, value]) => normalizedMxPhone(value));
  const raw = selected?.[1];
  const digits = String(raw || "").replace(/\D/g, "");
  const format = !selected
    ? fields.some(([, value]) => value != null && String(value).trim()) ? "no_comparable" : "ausente"
    : digits.length === 10 ? "mx_10"
      : digits.length === 12 && digits.startsWith("52") ? "mx_52_10"
        : digits.length === 13 && digits.startsWith("521") ? "mx_521_10" : "otro";
  return {
    format,
    source: selected?.[0] || "ninguna",
    status: uniqueClientPhoneCandidate(respondContact, clients).status,
  };
}

export function commercialLinkKey(clientId, propertyId = null) {
  return `commercial_link:${clientId}:${propertyId || "sin_propiedad"}`;
}

function messageText(message) {
  const value = message?.message?.text ?? message?.text ?? message?.payload?.text;
  return typeof value === "string" ? value.slice(0, 7000) : "";
}

function messageTime(message) {
  const value = message?.timestamp ?? message?.createdAt ?? message?.created_at ?? message?.sentAt;
  const numeric = Number(value);
  const date = Number.isFinite(numeric) && numeric > 0
    ? new Date(numeric < 1e11 ? numeric * 1000 : numeric)
    : new Date(value);
  if (Number.isFinite(date.getTime())) return date.toISOString();
  const messageId = Number(message?.messageId);
  if (!Number.isFinite(messageId) || messageId <= 0) return null;
  const fromId = new Date(messageId > 1e14 ? Math.floor(messageId / 1000) : messageId);
  return Number.isFinite(fromId.getTime()) ? fromId.toISOString() : null;
}

function moneyAmount(text) {
  const match = text.match(/(?:presupuesto|hasta|máximo|maximo)\s*(?:de|es|aprox(?:imadamente)?\.?|\:)?\s*\$?\s*([\d,.]+)\s*(millones?|mill[oó]n|mil|k|mxn|pesos)?/i);
  if (!match) return null;
  const raw = match[1].replace(/,/g, "");
  const amount = Number(raw);
  if (!Number.isFinite(amount)) return null;
  const unit = (match[2] || "").toLowerCase();
  const multiplier = /^mill/.test(unit) ? 1_000_000 : /^(mil|k)$/.test(unit) ? 1_000 : 1;
  const total = amount * multiplier;
  return total >= 2_000 && total <= 100_000_000 ? total : null;
}

export function extractRespondOpportunityContext(messages, now = Date.now()) {
  const recent = (messages || []).filter((message) => {
    if (!["incoming", "inbound"].includes(String(message?.traffic || message?.direction || "").toLowerCase())) return false;
    const timestamp = messageTime(message);
    return timestamp && now >= Date.parse(timestamp) && now - Date.parse(timestamp) <= 14 * DAY_MS;
  }).sort((a, b) => String(messageTime(b)).localeCompare(String(messageTime(a)))).slice(0, 8);
  const result = { source: "respond_message_context", reviewedMessages: recent.length, observedAt: recent.length ? messageTime(recent[0]) : null,
    intent: null, propertyCode: null, budgetMxn: null, stage: null };
  for (const message of recent) {
    const text = messageText(message);
    if (!text) continue;
    if (!result.propertyCode) result.propertyCode = text.match(PUBLIC_CODE)?.[0]?.toUpperCase() || null;
    if (!result.intent) {
      const buying = /\b(comprar|compra|en venta|quiero una casa|quiero un departamento)\b/i.test(text);
      const renting = /\b(rentar|renta|alquilar|arrendar|en alquiler)\b/i.test(text);
      if (buying !== renting) result.intent = buying ? "compra" : "renta";
    }
    if (!result.budgetMxn) result.budgetMxn = moneyAmount(text);
    if (!result.stage) {
      if (/\b(oferta|ofrezco|ofrecer)\b/i.test(text)) result.stage = "oferta mencionada";
      else if (/\b(negociar|negociaci[oó]n|contraoferta)\b/i.test(text)) result.stage = "negociación mencionada";
      else if (/\b(visita|visitar|conocer la propiedad|agendar cita|ver la casa|ver el departamento)\b/i.test(text)) result.stage = "visita solicitada";
      else if (/\b(informaci[oó]n|detalles|precio)\b/i.test(text)) result.stage = "información solicitada";
    }
  }
  return result;
}

export function chooseOpportunityEvidence({ snapshot, context, property = null, opportunity = null, appointment = null }) {
  const explicitService = String(snapshot?.atn_servicio || "").toLowerCase();
  const serviceIntent = /renta|arrend/.test(explicitService) ? "renta" : /venta|compra/.test(explicitService) ? "compra" : null;
  const propertyIntent = property?.status === "published" && /renta|arrend/i.test(property.operacion || "") ? "renta"
    : property?.status === "published" && /venta/i.test(property.operacion || "") ? "compra" : null;
  const intent = serviceIntent ? { value: serviceIntent, source: "campo_respond", certainty: "registrado" }
    : context?.intent ? { value: context.intent, source: "mensaje_reciente", certainty: "declarado_no_calificado" }
      : propertyIntent ? { value: propertyIntent, source: "ficha_publicada", certainty: "inferido" } : null;
  const budget = Number(snapshot?.ven_presupuesto_compra) > 0 ? { value: Number(snapshot.ven_presupuesto_compra), source: "campo_respond", certainty: "registrado" }
    : Number(snapshot?.ven_renta_mensual_objetivo) > 0 ? { value: Number(snapshot.ven_renta_mensual_objetivo), source: "campo_respond", certainty: "registrado" }
      : context?.budgetMxn ? { value: context.budgetMxn, source: "mensaje_reciente", certainty: "declarado_no_calificado" } : null;
  const stage = opportunity?.stage ? { value: opportunity.stage, source: "oportunidad_inmoadmin", certainty: "registrado" }
    : appointment ? { value: `cita ${appointment.estado || "registrada"}`, source: "cita_inmoadmin", certainty: "registrado" }
      : context?.stage ? { value: context.stage, source: "mensaje_reciente", certainty: "declarado_no_calificado" } : null;
  const nextAction = opportunity?.next_action ? { value: opportunity.next_action, source: "oportunidad_inmoadmin", certainty: "registrado" }
    : snapshot?.atn_proxima_accion ? { value: snapshot.atn_proxima_accion, source: "campo_respond", certainty: "registrado" }
      : context?.stage === "visita solicitada" ? { value: "Confirmar interés y disponibilidad para visita", source: "recomendación", certainty: "sugerido" }
        : context?.stage === "oferta mencionada" ? { value: "Verificar monto y condiciones de la oferta", source: "recomendación", certainty: "sugerido" } : null;
  const followUpAt = opportunity?.next_action_at || snapshot?.atn_fecha_proxima_accion || null;
  const zone = snapshot?.inm_zona ? { value: snapshot.inm_zona, source: "campo_respond", certainty: "registrado" }
    : property?.status === "published" && property.colonia ? { value: property.colonia, source: "ficha_publicada", certainty: "registrado" } : null;
  return { intent, budget, stage, nextAction, followUpAt, zone };
}

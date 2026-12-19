// Deterministic drafts for manual review. No provider writes or sending.
const DAY = 86400000;
const normalize = (value) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const textOf = (m) => String(m?.message?.text ?? m?.text ?? m?.payload?.text ?? "");
const directionOf = (m) => normalize(m?.traffic || m?.direction);
const outbound = (m) => ["outgoing", "outbound"].includes(directionOf(m));
const money = (n) => new Intl.NumberFormat("es-MX", { style:"currency",currency:"MXN",maximumFractionDigits:0 }).format(n);
const typeNames = { house:"casa", apartment:"departamento", loft:"loft" };
const propertyCode = (value) => /^(?:EMP|EB)-[A-Z0-9]+$/i.test(String(value ?? "")) ? String(value) : null;

export function respondConversationUrl(workspaceId, contactId) {
  if (!/^\d+$/.test(String(workspaceId ?? "")) || !/^\d+$/.test(String(contactId ?? ""))) return null;
  return `https://app.respond.io/space/${workspaceId}/inbox/${contactId}`;
}

export function buildCommercialReconnect({ demand, matching, messages, latest, snapshotAt, snapshotLastInbound, snapshotLastOutbound, now = Date.now() }) {
  const none = (reason) => ({ kind:"no_draft", reason, draft:null });
  const time = Date.parse(latest?.timestamp);
  const snapshotTime = Date.parse(snapshotAt);
  if (!Number.isFinite(time) || time > now || !Number.isFinite(snapshotTime) || snapshotTime > now || now - snapshotTime > 60*60*1000)
    return none("freshness_unverified");
  if ([snapshotLastInbound,snapshotLastOutbound].some(t => Number.isFinite(Date.parse(t)) && Date.parse(t)>time))
    return none("newer_snapshot_signal");
  if (["inactive_requires_review","excluded_for_review"].includes(demand?.status)) return none("excluded");
  // Explicit opt-out always blocks draft construction in the observed history.
  const incoming = (messages ?? []).filter(m => ["incoming","inbound"].includes(directionOf(m)));
  if (incoming.some(m => /\b(?:no me (?:contacten|escriban|llamen|manden mensajes|interesa)|dejen de (?:escribir|contactar|llamar)|ya no (?:me interesa|quiero informacion)|no quiero recibir|dame de baja|cancelar (?:mi )?suscripcion)\b/.test(normalize(textOf(m)))))
    return none("opt_out_requires_review");
  const lastText = normalize(textOf(latest.message)).trim();
  if (latest.direction === "outgoing" && now-time < DAY) return none("recent_outbound");
  if (latest.direction !== "incoming" && latest.direction !== "outgoing") return none("direction_unknown");
  if (!lastText || /^(?:reacciono|reacted)\b/.test(lastText) || /^(?:👍|gracias|ok|perfecto|muy bien)[.!\s]*$/.test(lastText)) return none("manual_review");
  if (latest.direction === "incoming" && /\b(?:cancel(?:ar|a|o|en) (?:mi |la |una )?(?:cita|visita)|ya (?:fui|visite|agende)|no (?:me )?(?:interesa|quiero|deseo).{0,25}(?:visita|ver|contacto))\b/.test(lastText)) return none("manual_review");
  if (now-time > 14*DAY) return none("stale_conversation");
  if (latest.direction === "incoming" && !/\b(?:cancel(?:ar|a|o)|no (?:me )?(?:interesa|puedo|quiero|deseo).{0,25}(?:visita|ver)|ya (?:fui|visite|agende))\b/.test(lastText) &&
      /\b(?:coordinar (?:una |la )?visita|agendar (?:una |la )?(?:visita|cita)|(?:me gustaria|quisiera|quiero|puedo) (?:ver|conocer|visitar)(?:la|lo)?|podria (?:ser )?(?:el dia de )?(?:manana|el lunes|el martes|el miercoles|el jueves|el viernes|el sabado|el domingo))\b/.test(lastText)) {
    return {kind:"visit",reason:"inbound_visit_request",draft:"¡Hola! Con mucho gusto coordinamos tu visita. ¿Qué día y horario te funcionarían mejor? Confirmamos disponibilidad antes de agendar.",propertyCode:null};
  }
  if (demand?.status !== "observed" || !demand.lastInboundAt) return none("insufficient_evidence");
  const age = now-Date.parse(demand.lastInboundAt);
  if (!Number.isFinite(age) || age > 14*DAY || age < 0) return none("stale_demand");
  const types = demand.types.map(t=>typeNames[t]).filter(Boolean).join(" o ");
  const op = demand.operation === "sale" ? "compra" : demand.operation === "rental" ? "renta" : null;
  if (!types || !op) return none("insufficient_evidence");
  const subject = `${types} en ${op === "compra" ? "venta" : "renta"}`;
  // Do not offer links in any reconnection after a recent outbound or when a
  // preference is missing/old. Never convert a credit amount to an assumed cap.
  const priorText = (messages ?? []).filter(outbound).map(m=>normalize(textOf(m))).join("\n");
  const candidate = matching?.status === "published_compatible" && !demand.needsReconfirmation && latest.direction === "incoming"
    ? matching.matches.find(p => propertyCode(p.propertyCode) && !priorText.includes(normalize(p.propertyCode)) && Number.isFinite(p.price) && p.price > 0)
    : null;
  if (candidate) {
    const code = propertyCode(candidate.propertyCode);
    return {kind:"published_option",reason:"compatible_unshared_listing",propertyCode:code,
      draft:`¡Hola! Retomando tu búsqueda de ${subject}, tenemos una opción publicada por ${money(candidate.price)} MXN${op === "renta" ? " al mes" : ""}. Te comparto la ficha: https://www.emporioinmobiliario.com.mx/propiedades/${code}\n¿Te interesa que confirmemos disponibilidad y coordinemos una visita?`};
  }
  if (latest.direction === "outgoing")
    return {kind:"reconnect",reason:"outbound_older_than_one_day",propertyCode:null,
      draft:`¡Hola! Retomando tu búsqueda de ${subject}, ¿sigues buscando? Con gusto revisamos qué opciones se ajustan a tus necesidades.`};
  if (!demand.budgets.length || !demand.zones.length || demand.needsReconfirmation)
    return {kind:"clarify",reason:"criteria_need_confirmation",propertyCode:null,
      draft:`¡Hola! Para ayudarte con tu búsqueda de ${subject}, ¿me confirmas tu presupuesto actual y las zonas que te funcionan? Así revisamos opciones sin salir de tus criterios.`};
  return {kind:"review",reason:"no_new_verified_option",propertyCode:null,
    draft:`¡Hola! Gracias por la información de tu búsqueda de ${subject}. Revisaremos las opciones que correspondan a tus criterios. ¿Te funciona que coordinemos una visita si encontramos una coincidencia disponible?`};
}

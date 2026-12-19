import { observeCommercialDemand, matchCommercialDemand } from "./commercialDemandObservation.mjs";
import { buildCommercialReconnect, respondConversationUrl } from "./commercialReconnect.mjs";
import { isCurrentLiveSnapshot } from "./respondCommercialLive.mjs";

export const OBSERVATION_KEY = "commercial_demand_v1";
const DAY = 86400000;
const safeCode = (value) => /^(?:EMP|EB)-[A-Z0-9]{4,20}$/i.test(String(value || "")) ? String(value).toUpperCase() : null;
const eligible = s => s?.sales_relevant === true && s.respond_record_active === true && s.respond_blocked === false && s.respond_conversation_status === "open";

export function commercialObservation(snapshot, messages, latest, now = Date.now()) {
  if (!eligible(snapshot)) return null;
  const demand = observeCommercialDemand(messages, { now, historyDays:30 });
  // Never retain text, even when a draft could be generated. Its reason and
  // structured evidence suffice to reconstruct a conservative manual suggestion.
  const reconnect = buildCommercialReconnect({ demand, matching:null, messages, latest, now,
    snapshotAt:snapshot.respond_last_synced_at, snapshotLastInbound:snapshot.respond_last_inbound_at,
    snapshotLastOutbound:snapshot.respond_last_outbound_at });
  const sentCodes = [...new Set(messages.filter(m=>["outgoing","outbound"].includes(String(m.traffic || m.direction).toLowerCase()))
    .flatMap(m=>String(m?.message?.text ?? m?.text ?? m?.payload?.text ?? "").match(/\b(?:EMP|EB)-[A-Z0-9]{4,20}\b/gi)||[])
    .map(safeCode).filter(Boolean))].slice(0,100);
  return {
    version:1, observedAt:snapshot.respond_last_synced_at, lastInboundAt:snapshot.respond_last_inbound_at,
    latestAt:latest?.timestamp || null, latestDirection:latest?.direction || null,
    demand, actionKind:reconnect.kind, actionReason:reconnect.reason, sentCodes,
    coverage:"recent_message_page",
  };
}

const typeNames={house:"casa",apartment:"departamento",loft:"loft"};
const formatMoney=n=>new Intl.NumberFormat("es-MX",{style:"currency",currency:"MXN",maximumFractionDigits:0}).format(n);
function manualDraft(obs, matching, now) {
  if (!obs.actionKind || obs.actionKind === "no_draft") return null;
  const d=obs.demand;
  if (obs.actionKind === "visit") return {kind:"visit",text:"¡Hola! Con gusto coordinamos tu visita. ¿Qué día y horario te funcionarían mejor? Confirmamos disponibilidad antes de agendar."};
  if (d.status !== "observed") return null;
  const subject=d.types.map(x=>typeNames[x]).filter(Boolean).join(" o ")+" en "+(d.operation==="sale"?"venta":"renta");
  if (obs.latestDirection === "outgoing" && now-Date.parse(obs.latestAt)>=DAY && obs.actionKind==="reconnect")
    return {kind:"reconnect",text:`¡Hola! Retomando tu búsqueda de ${subject}, ¿sigues buscando? Con gusto revisamos qué opciones se ajustan a tus necesidades.`};
  const candidate=obs.latestDirection==="incoming" && !d.needsReconfirmation && matching.status==="published_compatible" &&
    matching.matches.find(p=>safeCode(p.propertyCode)&&!obs.sentCodes.includes(safeCode(p.propertyCode)));
  if(candidate) return {kind:"option",text:`¡Hola! Retomando tu búsqueda de ${subject}, tenemos una opción publicada por ${formatMoney(candidate.price)} MXN${d.operation==="rental"?" al mes":""}. https://www.emporioinmobiliario.com.mx/propiedades/${safeCode(candidate.propertyCode)}\n¿Te interesa que confirmemos disponibilidad y coordinemos una visita?`,propertyCode:safeCode(candidate.propertyCode)};
  return {kind:"clarify",text:`¡Hola! Retomando tu búsqueda de ${subject}, ¿me confirmas si sigues buscando y cuáles son tus criterios actuales? Con gusto revisamos opciones.`};
}
export function buildCommercialDemandSummary(snapshots, properties, {now=Date.now(), today, inventoryComplete=false, workspaceId=null, contactScanComplete=false}={}) {
  const rows=[], gaps=new Map();
  const counts={examined:snapshots.length,current:0,observed:0,withBudget:0,withZone:0,compatible:0,noMatch:0,requiresReview:0,drafts:0};
  for(const s of snapshots) {
    if(!eligible(s) || !isCurrentLiveSnapshot(s,now)) continue;
    counts.current++;
    const obs=s.metadata?.[OBSERVATION_KEY];
    if(obs?.version!==1 || Date.parse(obs.observedAt)!==Date.parse(s.respond_last_synced_at) || Date.parse(obs.lastInboundAt)!==Date.parse(s.respond_last_inbound_at)) continue;
    if(!obs.latestAt || [s.respond_last_inbound_at,s.respond_last_outbound_at].some(t=>Date.parse(t)>Date.parse(obs.latestAt))) continue;
    counts.observed++;
    const d=obs.demand;
    if(d?.status!=="observed" && obs.actionKind!=="visit") continue;
    if(["opt_out_requires_review","excluded"].includes(obs.actionReason)) continue;
    if(d.budgets?.length) counts.withBudget++;
    if(d.zones?.length) counts.withZone++;
    const matching=matchCommercialDemand(d,properties,{today,inventoryComplete});
    if(matching.status==="published_compatible") counts.compatible++;
    else if(matching.status==="no_published_match") {
      counts.noMatch++;
      // Group one contact once by its declared alternative zones/types and limit.
      // Do not count multiple zones as multiple customers.
      const max=Math.max(...d.budgets.map(b=>b.max));
      const priceBand=d.operation==="sale" ? max<=1800000?"Hasta $1.8 M":max<=2400000?"$1.8–2.4 M":max<=3500000?"$2.4–3.5 M":"Más de $3.5 M"
        : max<8000?"Menos de $8 mil":max<12000?"$8–12 mil":max<16000?"$12–16 mil":max<25000?"$16–25 mil":"$25 mil o más";
      const group={operation:d.operation,types:[...d.types].sort(),zones:[...d.zones].sort(),priceBand};
      const key=JSON.stringify(group);
      const row=gaps.get(key)||{...group,contacts:0};
      row.contacts++;gaps.set(key,row);
    } else counts.requiresReview++;
    const draft=manualDraft(obs,matching,now);
    if(draft) counts.drafts++;
    if(!draft && matching.status!=="no_published_match") continue;
    rows.push({contactId:s.respond_contact_id,contactName:typeof s.metadata?.contact_name==="string"?s.metadata.contact_name.slice(0,100):null,
      conversationUrl:respondConversationUrl(workspaceId,s.respond_contact_id), latestAt:obs.latestAt, observedAt:obs.observedAt,
      operation:d.operation??null, types:d.types??[], zones:d.zones??[], budgets:d.budgets??[], bedrooms:d.bedrooms??[],
      matchingStatus:matching.status, matches:matching.matches.slice(0,3), draft});
  }
  const rank={visit:0,option:1,reconnect:2,clarify:3};
  rows.sort((a,b)=>(rank[a.draft?.kind]??9)-(rank[b.draft?.kind]??9)||String(b.latestAt).localeCompare(String(a.latestAt)));
  return {counts, contactScanComplete, inventoryComplete, readAt:new Date(now).toISOString(),
    gaps:[...gaps.values()].sort((a,b)=>b.contacts-a.contacts).slice(0,30), rows:rows.slice(0,100), totalRows:rows.length,
    coverage:"Recent open commercial snapshots only; partial conversation history; not a census"};
}

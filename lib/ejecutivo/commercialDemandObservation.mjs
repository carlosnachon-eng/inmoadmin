// Shadow-only observation. No contact mutations, customer communications or
// inferred qualification. Evidence refers to inbound messages, never AI text.
const DAY = 86400000;
const norm = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const uniq = (xs) => [...new Set(xs)];
const ZONES = [
  ["ciudad judicial", /\bciudad judicial\b/],
  ["anahuac", /\banahuac\b/], ["san aparicio", /\bsan aparicio\b/],
  ["maravillas", /\bmaravillas\b/], ["chapulco", /\bchapulco\b/],
  ["cuautlancingo", /\bcuautlancingo\b/], ["ocotlan", /\bocotlan\b/],
  ["morillotla", /\bmorillotla\b/], ["el barreal", /\b(?:el )?barreal\b/],
  ["recta a cholula", /\b(?:la recta|recta a cholula)\b/], ["momoxpan", /\bmomoxpan\b/],
  ["forjadores", /\bforjadores\b/], ["cruz del sur", /\bcruz del sur\b/],
  ["plaza san diego", /\bplaza san diego\b/], ["cascatta", /\bcascatta\b/],
  ["parque potosi", /\bparque potosi\b/], ["lomas de angelopolis", /\blomas (?:de angelopolis|angelopolis)\b/],
  ["san manuel", /\bsan manuel\b/], ["ciudad universitaria", /\b(?:ciudad universitaria|zona cu)\b/],
  ["zavaleta", /\bzavaleta\b/],
  ["lomas ii", /\blomas (?:ii|2)\b/],
  ["concepcion la cruz", /\bconcepcion la cruz\b/],
  ["la paz", /\bla paz\b/],
  ["reserva territorial atlixcayotl", /\b(?:reserva territorial|atlixcayotl)\b/],
  ["san andres cholula", /\bsan andres cholula\b/],
  ["san pedro cholula", /\bsan pedro cholula\b/], ["angelopolis", /\bangelopolis\b/],
  ["cholula", /\bcholula\b/], ["puebla", /\bpuebla\b/],
  ["amalucan", /\bamalucan\b/], ["centro", /\bcentro (?:de puebla|historico)\b/],
];
const GENERIC_ZONES = new Set(["puebla", "cholula", "angelopolis", "lomas de angelopolis"]);
const intentOf = (s) => {
  const buy = /\b(?:comprar|compra|venta|compr[oó])\b/.test(s);
  const rent = /\b(?:renta|rentar|alquilar|arrendar|alquiler)\b/.test(s);
  return buy === rent ? null : buy ? "sale" : "rental";
};
function propertyTypes(s) {
  const types = [];
  if (/\bcasas?\b/.test(s)) types.push("house");
  if (/\b(?:departamentos?|depas?)\b/.test(s)) types.push("apartment");
  if (/\blofts?\b/.test(s)) types.push("loft");
  return types;
}
// Interpret decimal commas in million/thousand expressions without confusing
// thousands separators (2,2 millones != 22 millones; 11,000 != 11).
export function parseDemandMoney(raw, unit = "") {
  const digits = String(raw ?? "").replace(/\s+/g, "");
  if (!/^\d[\d.,]*$/.test(digits)) return null;
  const mult = /^mill/.test(norm(unit)) ? 1e6 : /^(?:mil|k)$/.test(norm(unit)) ? 1000 : 1;
  const groups = digits.split(/[.,]/);
  let number;
  if (groups.length === 1) number = Number(digits);
  else if (groups.slice(1).every((x) => x.length === 3)) number = Number(groups.join(""));
  else if (mult > 1 && groups.length === 2 && groups[1].length <= 2)
    number = Number(groups.join("."));
  else return null;
  const amount = Math.round(number * mult);
  return Number.isSafeInteger(amount) && amount >= 1000 && amount <= 100000000 ? amount : null;
}

const AMOUNT = "(\\d[\\d.,]*)\\s*(millones?|millon|mil|k|mxn|pesos)?";
const marker = "(?:presupuesto(?:\\s+(?:es|de|hasta|maximo))*|hasta|maximo|menos de|limite(?:\\s+de)?)";
function budgetsIn(s) {
  const conditional = [...s.matchAll(new RegExp(marker + "\\s*[:=]?\\s*\\$?\\s*" + AMOUNT +
    "\\s*para\\s*(\\d{1,2})(?:\\s*(?:recamaras?|habitaciones?))?", "g"))].map((m) => ({
      max: parseDemandMoney(m[1], m[2]), min: null, bedrooms: Number(m[3]),
      maxExclusive: m[0].startsWith("menos de")
    })).filter((x) => x.max != null && x.bedrooms > 0 && x.bedrooms <= 12);
  if (conditional.length) return conditional;
  const range = s.match(new RegExp("(?:presupuesto(?:\\s*(?:de|es))*\\s*[:=]?|de)\\s*\\$?\\s*" + AMOUNT +
    "\\s*(?:a|y|-)\\s*\\$?\\s*" + AMOUNT));
  if (range) {
    const min = parseDemandMoney(range[1], range[2] || range[4]);
    const max = parseDemandMoney(range[3], range[4] || range[2]);
    if (min != null && max != null && min <= max) return [{ min, max, bedrooms: null, maxExclusive: false }];
  }
  const single = s.match(new RegExp(marker + "\\s*[:=]?\\s*\\$?\\s*" + AMOUNT));
  if (!single) return [];
  const max = parseDemandMoney(single[1], single[2]);
  return max == null ? [] : [{ min: null, max, bedrooms: null, maxExclusive: single[0].startsWith("menos de") }];
}
function readTimestamp(m) {
  const raw = m?.timestamp ?? m?.occurred_at ?? m?.createdAt ?? m?.created_at ?? m?.sentAt;
  if (raw == null) return null;
  const number = Number(raw);
  const d = Number.isFinite(number) && number > 0 ? new Date(number < 1e11 ? number * 1000 : number) : new Date(raw);
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}
const ref = (m) => ({ messageId: String(m.messageId ?? m.id ?? "").slice(0, 100) || null,
  at: new Date(readTimestamp(m)).toISOString() });
function evidenceIsOld(refs, now) { return refs.some((r) => now - Date.parse(r.at) > 14 * DAY); }

export function observeCommercialDemand(messages, { now = Date.now(), historyDays = 60 } = {}) {
  const inbound = (messages ?? []).filter((m) => ["incoming", "inbound"].includes(norm(m.traffic ?? m.direction)))
    .filter((m) => readTimestamp(m) != null && readTimestamp(m) <= now && now - readTimestamp(m) <= historyDays * DAY)
    .sort((a, b) => readTimestamp(a) - readTimestamp(b));
  const result = { operation: null, operationSource: null, types: [], zones: [], budgets: [], bedrooms: [], credit: null,
    unfurnished: null, furnished: null, pets: null, parking: null, largePatio: null, financingAmount: null, evidence: {}, lastInboundAt: null,
    status: "insufficient", reviewedInbound: inbound.length, needsReconfirmation: false };
  let excluded = false;
  let hasSearch = false;
  let inactive = false;
  let ambiguous = false;
  for (const m of inbound) {
    result.lastInboundAt = ref(m).at;
    const s = norm(m?.message?.text ?? m?.text ?? m?.payload?.text);
    if (!s) continue;
    // A service/owner contact is not a buyer or tenant prospect.
    if (/\b(?:pagar (?:la )?renta|pago de renta|recibo de renta|reparacion|mantenimiento de mi|queja|poner (?:mi|la) casa en renta|rentar mi (?:casa|departamento)|vender mi (?:casa|departamento)|soy (?:el |la )?propietari[oa])\b/.test(s)) {
      excluded = true;
      continue;
    }
    const r = ref(m);
    if (/\b(?:no me contacten|no me escriban|no quiero recibir|dame de baja|ya no busco|ya no estoy buscando|ya no me interesa|ya encontre (?:casa|departamento|algo)|ya (?:rente|compre) (?:una? |la |el )?(?:casa|departamento))\b/.test(s)) {
      inactive = true;
      continue;
    }
    const op = intentOf(s);
    const types = propertyTypes(s);
    // Only accept type clues from messages in a search context.
    if (op && (types.length || /\b(?:busco|buscando|interesa|disponible|opciones|presupuesto)\b/.test(s))) {
      if (result.operation && result.operation !== op) {
        result.types = []; result.zones = []; result.budgets = []; result.bedrooms = [];
        result.credit = null; result.financingAmount = null; result.unfurnished = null; result.furnished = null; result.pets = null; result.parking = null; result.largePatio = null;
        result.evidence = {};
      }
      result.operation = op; result.operationSource = "explicit"; hasSearch = true; inactive = false; result.evidence.operation = [r];
    }
    if (!hasSearch && types.length && /\b(?:busco|buscando|interesa|disponible|opciones|detalles)\b/.test(s)) hasSearch = true;
    if (!hasSearch) continue;
    // Corrections/negative criteria require manual verification, instead of
    // presenting an old preference as a verified match.
    if (/\b(?:no busco|no quiero|no me interesa|excepto|descarta|ya no|mejor|en lugar de|no en)\b/.test(s)
        && !/\b(?:no quiero con muebles|no amueblado|no quiero mascotas)\b/.test(s)) ambiguous = true;
    if (types.length) {
      if (/\b(?:solo|solamente|unicamente)\b/.test(s)) result.types = types;
      else result.types = uniq([...result.types, ...types]);
      result.evidence.types = uniqRefs([...(result.evidence.types ?? []), r]);
    }
    const zones = ZONES.filter(([, re]) => re.test(s)).map(([z]) => z);
    if (zones.length) {
      const specific = zones.filter((z) => !GENERIC_ZONES.has(z));
      const incomingZones = specific.length ? specific : zones;
      const combined = /\b(?:solo|solamente|unicamente)\b/.test(s) ? incomingZones : uniq([...result.zones, ...incomingZones]);
      result.zones = combined.some((z) => !GENERIC_ZONES.has(z)) ? combined.filter((z) => !GENERIC_ZONES.has(z)) : combined;
      result.evidence.zones = uniqRefs([...(result.evidence.zones ?? []), r]);
    }
    const budgets = budgetsIn(s);
    if (budgets.length) { result.budgets = budgets; result.evidence.budgets = [r]; }
    const beds = [...s.matchAll(/\b(\d{1,2})(?:\s*(?:o|y|a)\s*(\d{1,2}))?\s*(?:recamaras?|habitaciones?)\b/g)]
      .flatMap((m) => [Number(m[1]), ...(m[2] ? [Number(m[2])] : [])]).filter((n) => n > 0 && n <= 12);
    if (beds.length || budgets.some((b) => b.bedrooms)) {
      result.bedrooms = uniq([...beds, ...budgets.map((b) => b.bedrooms).filter(Boolean)]);
      result.evidence.bedrooms = [r];
    }
    if (/\b(?:infonavit|cofinavit|fovissste|credito (?:hipotecario|bancario))\b/.test(s)) {
      result.credit = /\bcofinavit\b/.test(s) ? "cofinavit" : /\binfonavit\b/.test(s) ? "infonavit" :
        /\bfovissste\b/.test(s) ? "fovissste" : "bank";
      result.evidence.credit = [r];
      // A credit amount isn't necessarily the available total purchase budget.
      const financed = s.match(new RegExp("(?:infonavit|cofinavit|fovissste|credito hipotecario|credito bancario)\\s+(?:de|por)\\s*\\$?\\s*" + AMOUNT));
      if (financed) {
        result.financingAmount = parseDemandMoney(financed[1], financed[2]);
        if (result.financingAmount) result.evidence.financingAmount = [r];
      }
      if (!result.operation && hasSearch) {
        result.operation = "sale"; result.operationSource = "inferred_from_credit";
        result.evidence.operation = [r];
      }
    }
    if (/\b(?:sin muebles|no quiero con muebles|no amueblado|sin amueblar)\b/.test(s)) {
      result.unfurnished = true; result.furnished = false; result.evidence.unfurnished = [r];
    } else if (/\b(?:amueblad[oa]s?|con muebles)\b/.test(s)) {
      result.furnished = true; result.unfurnished = false; result.evidence.furnished = [r];
    }
    if (/\b(?:mascotas?|perr[oa]s?|gat[oa]s?)\b/.test(s) && !/\b(?:sin mascotas|no tengo mascotas|no quiero mascotas)\b/.test(s)) {
      result.pets = true; result.evidence.pets = [r];
      // The published boolean cannot establish breed, count or size acceptance.
      ambiguous = true;
    }
    if (/\b(?:cochera|estacionamiento|cajon)\b/.test(s)) {
      const cars = s.match(/\b(?:cochera|estacionamiento)\s*(?:para|de)\s*(\d+)\s*(?:autos?|coches?|vehiculos?)\b/);
      result.parking = cars ? Number(cars[1]) : 1; result.evidence.parking = [r];
    }
    if (/\b(?:patio|jardin)\s+(?:amplio|grande)\b/.test(s)) {
      result.largePatio = true; result.evidence.largePatio = [r];
    }
  }
  function uniqRefs(xs) { return [...new Map(xs.map((x) => [x.messageId ?? x.at, x])).values()].slice(-6); }
  if (inactive) return { status: "inactive_requires_review", reviewedInbound: inbound.length, lastInboundAt: result.lastInboundAt };
  if (excluded) return { status: "excluded_for_review", reviewedInbound: inbound.length, lastInboundAt: result.lastInboundAt };
  if (result.operation && result.types.length) result.status = "observed";
  result.needsReconfirmation = ambiguous || result.operationSource === "inferred_from_credit" || Object.values(result.evidence).some((refs) => evidenceIsOld(refs, now)) ||
    !result.lastInboundAt || now - Date.parse(result.lastInboundAt) > 14 * DAY;
  return result;
}

function classifyType(p) {
  const t = norm(p.tipo);
  if (t.includes("casa")) return "house";
  if (t.includes("loft") || /\bloft\b/.test(norm(p.titulo))) return "loft";
  if (t.includes("departamento")) return "apartment";
  return null;
}
function creditOk(required, p) {
  if (!required) return true;
  const credits = Array.isArray(p.creditos_aceptados) ? p.creditos_aceptados.map(norm) : [];
  if (!credits.length) return null;
  return required === "bank" ? credits.some((x) => /bancar|hipotec/.test(x)) : credits.includes(required);
}
function zoneOk(zones, p) {
  if (!zones.length) return null;
  const location = norm([p.ciudad, p.colonia, p.titulo].filter(Boolean).join(" "));
  if (!location) return null;
  if (zones.some((z) => ZONES.find(([key]) => key === z)?.[1].test(location))) return true;
  return false;
}
export function matchCommercialDemand(demand, properties, { today = new Date().toISOString().slice(0, 10), inventoryComplete = true } = {}) {
  if (demand?.status !== "observed") return { status: "insufficient", matches: [], review: [] };
  const matches = [], review = [];
  for (const p of properties ?? []) {
    if (p.status !== "published" || p.operacion !== demand.operation || !demand.types.includes(classifyType(p))) continue;
    if (p.moneda && norm(p.moneda) !== "mxn") continue;
    if (p.fecha_disponibilidad && String(p.fecha_disponibilidad).slice(0, 10) > today) continue;
    const price = Number(p.precio);
    const beds = Number(p.recamaras);
    if (!Number.isFinite(price) || price <= 0) continue;
    const reasons = [];
    if (demand.bedrooms.length && (!Number.isFinite(beds) || !demand.bedrooms.includes(beds))) continue;
    const budgets = demand.budgets.filter((b) => b.bedrooms == null || b.bedrooms === beds);
    if (demand.budgets.length && !budgets.length) continue;
    if (budgets.length && !budgets.some((b) => (b.maxExclusive ? price < b.max : price <= b.max) && (b.min == null || price >= b.min))) continue;
    if (!demand.budgets.length) reasons.push("budget_unknown");
    const z = zoneOk(demand.zones, p);
    if (z === false) continue;
    if (z == null) reasons.push("zone_unknown");
    const credit = creditOk(demand.credit, p);
    if (credit === false) continue;
    if (credit == null) reasons.push("credit_unverified");
    if (demand.unfurnished) {
      const furnishing = norm(p.amueblado);
      if (/^(?:amueblado|semiamueblado|semi amueblado)$/.test(furnishing)) continue;
      if (!/vacio|sin muebles|sin amueblar/.test(furnishing)) reasons.push("furnishing_unverified");
    }
    if (demand.furnished) {
      const furnishing = norm(p.amueblado);
      if (/vacio|sin muebles|sin amueblar/.test(furnishing)) continue;
      if (!/^amueblad[oa]$/.test(furnishing)) reasons.push("furnishing_unverified");
    }
    if (demand.pets) {
      if (p.mascotas_permitidas === false) continue;
      reasons.push("pet_terms_unverified");
    }
    if (demand.parking) {
      if (p.estacionamientos == null) reasons.push("parking_unverified");
      else if (Number(p.estacionamientos) < demand.parking) continue;
    }
    if (demand.largePatio && !/\b(?:patio|jardin) (?:amplio|grande)\b/.test(norm(p.descripcion))) reasons.push("large_patio_unverified");
    if (demand.needsReconfirmation) reasons.push("demand_reconfirmation");
    const item = { propertyCode: p.public_id, title: p.titulo, price, bedrooms: beds, reasons };
    (reasons.length ? review : matches).push(item);
  }
  const sort = (a,b) => a.price-b.price || String(a.propertyCode).localeCompare(String(b.propertyCode));
  const completeDemand = demand.budgets.length && demand.zones.length && !demand.needsReconfirmation;
  return { status: matches.length ? "published_compatible" : review.length ? "requires_review" :
      inventoryComplete && completeDemand ? "no_published_match" : "insufficient",
    matches: matches.sort(sort).slice(0, 10), review: review.sort(sort).slice(0, 10) };
}

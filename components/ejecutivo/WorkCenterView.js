import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import RespondFreshnessNotice from "../RespondFreshnessNotice";
import Head from "next/head";
import Layout, { brand } from "../Layout";
import { supabase } from "../../lib/supabase";
import { classifyCommercialAttention } from "../../lib/ejecutivo/commercialRecoveryGuard.mjs";
import { executiveLiveSummary } from "../../lib/ejecutivo/executiveLiveSummary.mjs";
import {
  requestManagementIntervention,
  subscribeVisibleRefresh,
} from "../../lib/ejecutivo/managementIntervention";

const publicAppEnv = String(process.env.NEXT_PUBLIC_APP_ENV || "").trim().toLowerCase();
const isPreviewUi = ["dev", "development", "preview"].includes(publicAppEnv);
const fase2aEnabled = process.env.NEXT_PUBLIC_FASE_2A_ENABLED === "true";

const fmtMoney = (value) => new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  maximumFractionDigits: 0,
}).format(Number(value || 0));

const filterItems = (items, filter) => {
  if (!filter || filter === "todos") return items;
  if (["gerencia", "impulso", "asesor"].includes(filter)) return items.filter((item) => item.attention?.kind === filter);
  if (filter === "hoy") return items.filter((item) => item.types?.includes("hoy") || item.types?.includes("cita"));
  if (filter === "vencidos") return items.filter((item) => item.types?.includes("vencido"));
  if (filter === "sin_respuesta") return items.filter((item) => item.types?.includes("sin_respuesta"));
  if (filter === "citas") return items.filter((item) => item.types?.includes("cita"));
  if (filter === "oportunidades") return items.filter((item) => item.types?.includes("oportunidad") || item.opportunityId);
  if (filter === "riesgo") return items.filter((item) => item.types?.includes("riesgo"));
  return items;
};

const tone = {
  critica: { bg: "#fef2f2", color: "#991b1b", border: "#fecaca", label: "Crítica" },
  alta: { bg: "#fffbeb", color: "#92400e", border: "#fde68a", label: "Alta" },
  normal: { bg: "#f9fafb", color: "#374151", border: "#e5e7eb", label: "Normal" },
  bajo: { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0", label: "Bajo" },
};

const filters = [
  ["todos", "Todo"],
  ["gerencia", "Revisión gerencial"],
  ["impulso", "Impulso comercial"],
  ["asesor", "Seguimiento del asesor"],
  ["hoy", "Hoy"],
  ["vencidos", "Vencidos"],
  ["sin_respuesta", "Sin respuesta"],
  ["citas", "Citas"],
  ["oportunidades", "Oportunidades"],
  ["riesgo", "Riesgo"],
];

const severityRank = { critica: 0, alta: 1, normal: 2, bajo: 3 };
const ACTIVE_INTERVENTION_STATUSES = new Set(["pendiente", "en_seguimiento", "sin_mejora"]);
const signalLabels = {
  sin_respuesta: "Conversación",
  vencido: "Vencido",
  riesgo: "Riesgo",
  cita: "Cita",
  hoy: "Hoy",
  oportunidad: "Oportunidad",
  sin_actividad: "Sin actividad",
};

const textLabels = {
  "new lead": "Nuevo lead",
  new_lead: "Nuevo lead",
  "en atencion": "En atención",
  en_atencion: "En atención",
  contactado: "Contactado",
  "responder conversacion": "Responder conversación",
  responder_conversacion: "Responder conversación",
  pendiente_confirmar: "Pendiente por confirmar",
  confirmada: "Confirmada",
  cancelada: "Cancelada",
  no_show: "No-show",
  realizada: "Realizada",
  evaluable: "Evaluable",
  ausencia_temporal: "Ausencia temporal",
  fuera_temporal: "Fuera temporal",
  sin_configurar: "Sin configurar",
  requiere_revision: "Requiere revisión",
  open: "Abierta",
  closed: "Cerrada",
  critico: "Crítico",
  whatsapp: "WhatsApp",
  "respond.io": "Respond.io",
  visita_agendada: "Visita agendada",
  "cita agendada": "Cita agendada",
  "cita calificada": "Cita calificada",
};

const relevanceStage = {
  cierre_ganado: 10,
  contrato_firma: 9,
  apartado: 8,
  oferta: 7,
  cita_calificada: 6,
  cita_agendada: 5,
  contactado: 4,
  lead: 3,
};

function unique(values) {
  return [...new Set((values || []).filter(Boolean))];
}

function labelize(value) {
  const text = String(value || "").trim();
  if (!text) return "n/d";
  const key = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return textLabels[key] || textLabels[text] || text.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function cleanContactName(value) {
  const text = String(value || "").trim();
  if (!text || !/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]/.test(text)) return "Contacto sin nombre";
  return text;
}

function formatReviewDate(value) {
  if (!value) return "";
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" }).replace(".", "");
}

function formatDateTime(value) {
  if (!value) return "Sin fecha";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Sin fecha";
  return date.toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" });
}

function fmtDateTimeShort(value) {
  if (!value) return "Sin sincronización registrada";
  return formatDateTime(value);
}

function elapsedSince(value, now = Date.now()) {
  const timestamp = Date.parse(value || "");
  if (!Number.isFinite(timestamp) || timestamp > now) return "Sin tiempo verificable";
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} días`;
}

function displayAction(value, context = {}) {
  const text = String(value || "").trim();
  const normalized = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
  if (normalized === "liberar clientes esperando respuesta") {
    const count = String(context.reason || "").match(/(\d+)\s+clientes esperando respuesta/)?.[1];
    return count ? `Revisar y responder hoy los ${count} clientes pendientes` : "Revisar y responder clientes pendientes";
  }
  const actionLabels = {
    "confirmar asistencia y enviar ubicacion": "Confirmar asistencia y enviar ubicación",
    "confirmar asistencia": "Confirmar asistencia",
    "enviar contraoferta revisada": "Enviar contraoferta revisada",
    "preparar apartado y documentos": "Preparar apartado y documentos",
    "retomar contacto y calificar presupuesto": "Retomar contacto y calificar presupuesto",
    "negociar condiciones de renta": "Negociar condiciones de renta",
  };
  if (actionLabels[normalized]) return actionLabels[normalized];
  return text.replace(/_/g, " ");
}

function normalizeKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function interventionContextKey(item) {
  const signal = (item.types || item.signals || [item.type]).find(Boolean) || "revision";
  if (item.opportunityId) return `opportunity:${item.opportunityId}:signal:${signal}`;
  if (item.citaId) return `cita:${item.citaId}:signal:${signal}`;
  if (item.respondContactId) return `respond:${item.respondContactId}:signal:${signal}`;
  return `work-item:${item.id}:signal:${signal}`;
}

function interventionReasonForItem(item) {
  const client = cleanContactName(item.client);
  const property = item.property ? ` · ${item.property}` : "";
  const signal = compactSignals(item).join(" + ") || "Revisión gerencial";
  return `${signal} · ${client}${property}`.slice(0, 220);
}

function recommendedActionForItem(item) {
  if (item.types?.includes("sin_respuesta")) return "Revisar y responder conversación pendiente";
  if (item.types?.includes("vencido")) return "Revisar seguimiento vencido y definir siguiente acción";
  if (item.types?.includes("riesgo")) return "Revisar riesgo con el asesor y acordar siguiente paso";
  if (item.types?.includes("cita")) return "Confirmar o actualizar la cita";
  return displayAction(item.nextAction) || "Revisar operación y acordar siguiente paso";
}

function findActiveInterventionForItem(item, interventions = []) {
  const contextKey = interventionContextKey(item);
  const reason = normalizeKey(interventionReasonForItem(item));
  return (interventions || []).find((intervention) => (
    ACTIVE_INTERVENTION_STATUSES.has(intervention.status)
    && intervention.advisor_profile_id === item.ownerId
    && (
      intervention?.indicators?.contextKey === contextKey
      || normalizeKey(intervention.reason) === reason
    )
  )) || null;
}

function consolidateWorkItems(items) {
  const groups = new Map();
  (items || []).forEach((item) => {
    const relationKey = item.clientId ? `client:${item.clientId}:${item.property || item.opportunityId || item.citaId || ""}` : null;
    const key = relationKey
      || (item.respondContactId ? `respond:${item.respondContactId}` : null)
      || (item.opportunityId ? `opp:${item.opportunityId}` : null)
      || (item.citaId ? `cita:${item.citaId}` : null)
      || `item:${item.id}`;
    const current = groups.get(key);
    if (!current) {
      groups.set(key, {
        ...item,
        client: cleanContactName(item.client),
        ids: [item.id],
        types: unique(item.types || [item.type]),
        signals: unique(item.types || [item.type]),
        reasons: unique([item.reason]),
      });
      return;
    }
    const preferred = (severityRank[item.severity] ?? 9) < (severityRank[current.severity] ?? 9) ? item : current;
    const stage = (relevanceStage[item.stage] || 0) > (relevanceStage[current.stage] || 0) ? item.stage : current.stage;
    groups.set(key, {
      ...current,
      title: preferred.title || current.title,
      severity: preferred.severity || current.severity,
      client: cleanContactName(current.client || item.client),
      property: current.property || item.property,
      stage: stage || current.stage || item.stage,
      nextAction: preferred.nextAction || current.nextAction || item.nextAction,
      dueAt: preferred.dueAt || current.dueAt || item.dueAt,
      risk: ["critico", "alto"].includes(preferred.risk) ? preferred.risk : current.risk || item.risk,
      channel: unique([current.channel, item.channel]).join(" + "),
      conversationStatus: current.conversationStatus || item.conversationStatus,
      opportunityId: current.opportunityId || item.opportunityId,
      respondContactId: current.respondContactId || item.respondContactId,
      respondDeepLink: current.respondDeepLink || item.respondDeepLink,
      confirmationStatus: current.confirmationStatus || item.confirmationStatus,
      citaId: current.citaId || item.citaId,
      citaEstado: current.citaEstado || item.citaEstado,
      citaConfirmacionEstado: current.citaConfirmacionEstado || item.citaConfirmacionEstado,
      citaNotas: current.citaNotas || item.citaNotas,
      ownerId: current.ownerId || item.ownerId,
      ownerName: current.ownerName || item.ownerName,
      ids: unique([...(current.ids || []), item.id]),
      types: unique([...(current.types || []), ...(item.types || [item.type])]),
      signals: unique([...(current.signals || []), ...(item.types || [item.type])]),
      reasons: unique([...(current.reasons || []), item.reason]),
    });
  });
  return [...groups.values()].sort((a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) || String(a.dueAt || "").localeCompare(String(b.dueAt || "")));
}

function priorityGroups(items) {
  const count = (fn) => items.filter(fn).length;
  return [
    {
      key: "sin_respuesta",
      variant: "critica",
      count: count((item) => item.types?.includes("sin_respuesta")),
      label: "clientes esperando respuesta",
      singular: "cliente esperando respuesta",
      filter: "sin_respuesta",
    },
    {
      key: "vencidos",
      variant: "critica",
      count: count((item) => item.types?.includes("vencido")),
      label: "seguimientos vencidos",
      singular: "seguimiento vencido",
      filter: "vencidos",
    },
    {
      key: "riesgo",
      variant: "alta",
      count: count((item) => item.types?.includes("riesgo")),
      label: "oportunidades en riesgo",
      singular: "oportunidad en riesgo",
      filter: "riesgo",
    },
    {
      key: "citas",
      variant: "alta",
      count: count((item) => item.types?.includes("cita") && item.confirmationStatus === "pendiente_confirmar"),
      label: "citas agendadas por confirmar",
      singular: "cita agendada por confirmar",
      filter: "citas",
    },
    {
      key: "hoy",
      variant: "normal",
      count: count((item) => item.types?.includes("hoy")),
      label: "próximas acciones para hoy",
      singular: "próxima acción para hoy",
      filter: "hoy",
    },
  ].filter((group) => group.count > 0);
}

function Badge({ children, variant = "normal" }) {
  const st = tone[variant] || tone.normal;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", borderRadius: 999, border: `1px solid ${st.border}`, background: st.bg, color: st.color, padding: "4px 9px", fontSize: 11, fontWeight: 900, whiteSpace: "nowrap" }}>
      {children}
    </span>
  );
}

function Card({ label, value, sub, strong }) {
  return (
    <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 14, padding: 16, boxShadow: "0 1px 3px rgba(17,24,39,.05)" }}>
      <p style={{ margin: 0, color: "#6b7280", fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4, fontWeight: 900 }}>{label}</p>
      <p style={{ margin: "8px 0 0", color: strong ? brand.red : "#111827", fontSize: 25, fontWeight: 950 }}>{value}</p>
      {sub && <p style={{ margin: "5px 0 0", color: "#6b7280", fontSize: 12, lineHeight: 1.4 }}>{sub}</p>}
    </div>
  );
}

function EmptyModuleNotice({ data, liveSummary }) {
  const coverage = data?.dataCoverage || {};
  const interventions = data?.interventions || [];
  if (coverage.opportunities || coverage.respondSnapshots || interventions.length || liveSummary?.observed) return null;
  return (
    <Panel style={{ marginBottom: 16, borderColor: "#fde68a", background: "#fffbeb" }}>
      <strong style={{ color: "#92400e" }}>Sin cobertura comercial actual comprobada.</strong>
      <p style={{ margin: "6px 0 0", color: "#6b7280", fontSize: 12, lineHeight: 1.45 }}>
        Aún no hay oportunidades registradas en este módulo, no se ha realizado una sincronización de conversaciones
        o no existen intervenciones guardadas. Los indicadores se muestran como estado inicial, no como conclusión comercial definitiva.
      </p>
    </Panel>
  );
}

function CommercialChain({ detail, onConfirmLink, onConfirmAppointment }) {
  const [nextAction, setNextAction] = useState("Revisar interés y acordar siguiente paso");
  const [followUpAt, setFollowUpAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const matchableAppointments = (detail.relatedAppointments || []).filter((item) => item.sameProperty && !item.linkedToOpportunity);
  const confirm = async () => {
    if (!window.confirm(`¿Registrar una nueva oportunidad para ${detail.client.name}? La identidad ya fue confirmada por separado. No se enviarán mensajes.`)) return;
    setBusy(true); setMessage("");
    try { await onConfirmLink(detail, nextAction, followUpAt); setMessage("Oportunidad registrada. Actualizando datos..."); }
    catch (error) { setMessage(error.message || "No se pudo crear la oportunidad."); }
    finally { setBusy(false); }
  };
  return <div style={{ ...muted, borderTop: "1px solid #e5e7eb", marginTop: 8, paddingTop: 8 }}>
    <strong>Cadena comercial en InmoAdmin:</strong> {detail.client ? <>
      Cliente <a href={`/clientes/${detail.client.id}`}>{detail.client.name}</a> (vínculo por ID registrado)
    </> : detail.clientConflict ? "Identidades en conflicto: revisión manual necesaria" : "Cliente no vinculado"}
    {detail.candidate && !detail.client && <div style={{ color: "#92400e" }}>Candidato, NO confirmado: <a href={`/clientes/${detail.candidate.clientId}`}>{detail.candidate.name}</a> · teléfono exacto único · {detail.candidate.appointmentCount} cita(s) y {detail.candidate.opportunityCount} oportunidad(es) del candidato. Revisa ambos registros antes de confirmar.</div>}
    <div>Propiedad: {detail.property ? `${detail.property.code} (${detail.property.source.replaceAll("_", " ")})` : "sin ficha enlazada"} → Cita: {detail.appointment ? `${detail.appointment.status || "registrada"} · ${fmtDateTimeShort(detail.appointment.at)}` : detail.relatedAppointments?.length ? `${detail.relatedAppointments.length} cita(s) del cliente; propiedad por comprobar` : "sin cita vinculada"} → Oportunidad: {detail.opportunity ? detail.opportunity.stage : "sin oportunidad registrada"} → Cierre: {detail.closure ? `${detail.closure.status} · ${detail.closure.at || "sin fecha"}` : "sin cierre vinculado"}</div>
    {detail.client && !detail.opportunity && detail.relatedOpportunities?.length > 0 && <div>Oportunidades existentes del cliente: {detail.relatedOpportunities.length}. Revisa si corresponden a esta conversación; no se vinculan automáticamente.</div>}
    {detail.client && detail.relatedFollowups?.length > 0 && <div>Seguimientos registrados del cliente: {detail.relatedFollowups.length}; último {fmtDateTimeShort(detail.relatedFollowups[0].at)}. No se atribuyen automáticamente a esta propiedad.</div>}
    {detail.opportunity && matchableAppointments.length === 1 && onConfirmAppointment && <button type="button" disabled={busy} style={{ ...secondaryButtonStyle, marginTop: 8 }} onClick={async () => {
      if (!window.confirm("¿Confirmas que esta cita corresponde a la misma oportunidad, cliente y propiedad? No se modificará su fecha ni estado.")) return;
      setBusy(true); setMessage("");
      try { await onConfirmAppointment(detail, matchableAppointments[0].id); setMessage("Cita vinculada. Actualizando datos..."); }
      catch (error) { setMessage(error.message || "No se pudo vincular la cita."); }
      finally { setBusy(false); }
    }}>Confirmar vínculo de cita</button>}
    {matchableAppointments.length > 1 && <div>Varias citas del mismo cliente y propiedad: requiere elegir la correcta; no se vinculan automáticamente.</div>}
    {detail.client?.source === "identidad_confirmada_direccion" && !detail.opportunity && ["compra", "renta"].includes(detail.intent?.value) && detail.relatedOpportunities?.length === 0 && onConfirmLink && <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", gap: 8, marginTop: 8 }}>
      <label>Próxima acción<br/><input value={nextAction} onChange={(event) => setNextAction(event.target.value)} maxLength={200} style={{ ...inputStyle, width: 260 }} /></label>
      <label>Fecha (opcional)<br/><input type="date" value={followUpAt} onChange={(event) => setFollowUpAt(event.target.value)} style={{ ...inputStyle, width: 165 }} /></label>
      <button type="button" onClick={confirm} disabled={busy || nextAction.trim().length < 8} style={secondaryButtonStyle}>{busy ? "Registrando..." : "Crear oportunidad (acción separada)"}</button>
    </div>}
    {message && <div role="status">{message}</div>}
  </div>;
}

function ClientIdentityReview({ review, onDecision }) {
  const [filter, setFilter] = useState("pending");
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState("");
  const rows = (review?.rows || []).filter((row) => filter === "all" || row.status === filter);
  const decide = async (row, decision) => {
    const label = decision === "confirmed" ? "confirmar que son el mismo cliente" : decision === "rejected" ? "descartar la coincidencia" : "dejar pendiente de revisión";
    if (!window.confirm(`¿Quieres ${label}? Esta decisión no crea oportunidades ni modifica citas.`)) return;
    setBusyId(row.contactId); setNotice("");
    try {
      await onDecision(row, decision);
      setNotice("Decisión guardada. Los vínculos comerciales existentes permanecen sin cambios.");
    } catch (error) { setNotice(error.message || "No se pudo guardar la decisión."); }
    finally { setBusyId(null); }
  };
  return <Panel style={{ marginBottom: 16 }}>
    <h2 style={{ ...h2, fontSize: 20 }}>Confirmación independiente de clientes</h2>
    <p style={muted}>Compara los registros antes de decidir. El teléfono exacto es una pista, no una identidad confirmada. Confirmar conserva sólo el vínculo cliente–contacto; no crea oportunidades ni cambia conversaciones de Respond.io.</p>
    {!review?.ok ? <p role="status">{review?.error || "Cargando coincidencias actuales. No se presentan ceros sin una lectura completa."}</p> : <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <Badge>{review.counts.confirmed} confirmados</Badge><Badge>{review.counts.rejected} descartados</Badge>
        <Badge>{review.counts.pending} pendientes</Badge>
        {review.counts.unavailable > 0 && <Badge>{review.counts.unavailable} sin lectura verificable</Badge>}
        <span style={muted}>{review.counts.total} candidatos listados{review.auditedTotal != null && review.auditedTotal !== review.counts.total ? ` de ${review.auditedTotal} detectados en el ciclo; los restantes esperan una lectura vigente` : ""} · leído {fmtDateTimeShort(review.readAt)}</span>
      </div>
      <label>Mostrar <select value={filter} onChange={(event) => setFilter(event.target.value)} style={{ ...inputStyle, width: "auto" }}>
        <option value="pending">Pendientes</option><option value="confirmed">Confirmados</option><option value="rejected">Descartados</option><option value="all">Todos</option>
      </select></label>
      {notice && <p role="status">{notice}</p>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))", gap: 10, marginTop: 12 }}>
        {rows.map((row) => <div key={row.contactId} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 12, minWidth: 0, overflowWrap: "anywhere" }}>
          <strong>Respond.io:</strong> {row.respondName || `Contacto ${row.contactId}`} · {row.respondPhone || "teléfono no disponible"}
          <div><strong>InmoAdmin:</strong> {row.clientId ? <a href={`/clientes/${row.clientId}`}>{row.clientName || "Cliente"}</a> : "sin candidato verificable"} · {row.clientPhone || "teléfono no disponible"}</div>
          <div style={muted}>Contacto ID {row.contactId} · {row.evidence}</div>
          {row.respondLink && <div><a href={row.respondLink} target="_blank" rel="noopener noreferrer">Comparar conversación en Respond.io</a></div>}
          <div style={muted}>Registros existentes del cliente: {row.existingAppointments?.length || 0} cita(s), {row.existingOpportunities?.length || 0} oportunidad(es). Se consultan; no se modifican ni atribuyen automáticamente a esta conversación.</div>
          {row.directRelationship && <div style={muted}>Ya existe una relación directa en cita u oportunidad. No puede descartarse aquí sin revisar ese registro.</div>}
          <div style={muted}>Estado: {row.status === "confirmed" ? "Identidad confirmada" : row.status === "rejected" ? "Coincidencia descartada" : row.status === "pending" ? "Pendiente de revisión" : "Datos cambiaron o no están disponibles"}{row.reviewedAt ? ` · decisión ${fmtDateTimeShort(row.reviewedAt)}` : ""}</div>
          {row.available && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
            <button type="button" style={secondaryButtonStyle} disabled={busyId === row.contactId || row.status === "confirmed"} onClick={() => decide(row, "confirmed")}>Confirmar mismo cliente</button>
            <button type="button" style={secondaryButtonStyle} disabled={busyId === row.contactId || row.status === "rejected" || row.directRelationship} onClick={() => decide(row, "rejected")}>Descartar</button>
            <button type="button" style={secondaryButtonStyle} disabled={busyId === row.contactId} onClick={() => decide(row, "pending")}>Dejar pendiente</button>
          </div>}
        </div>)}
      </div>
      {!rows.length && <p style={muted}>No hay registros en este estado dentro del ciclo vigente.</p>}
    </>}
  </Panel>;
}

function ExecutiveLiveDashboard({ live, summary, data, demo, context, review, isDirection, onConfirmLink, onConfirmAppointment, onOpenJournal }) {
  const management = data?.managementSummary || {};
  const opportunityCount = data?.dataCoverage?.opportunities;
  const coverage = Boolean(live?.lastCompleteCycleAt) && summary?.fresh === summary?.observed && !live?.truncated;
  const contextById = new Map((context?.contacts || []).map((row) => [row.contactId, row]));
  const observedOpportunities = (context?.contacts || []).filter((row) => row.intent || row.property || row.appointment || row.opportunity || row.stage || row.candidate || row.client);
  const evidenceText = (field) => field ? `${field.value} (${field.source.replaceAll("_", " ")}; ${field.certainty.replaceAll("_", " ")})` : "Sin dato verificable";
  return (
    <section style={{ marginBottom: 16 }} aria-label="Situación comercial actual">
      <h2 style={{ ...h2, fontSize: 21 }}>Situación comercial · Ventas y Rentas</h2>
      <p style={muted}>Lectura directa de Respond.io: conversaciones abiertas observadas, no prospectos calificados ni operaciones. Los indicadores de citas y oportunidades proceden de registros estructurados de InmoAdmin.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))", gap: 10, marginTop: 12 }}>
        <Card label="Conversaciones abiertas observadas" value={demo ? "No conectado" : summary ? summary.observed : "Sin dato vigente"} sub={summary ? `${summary.fresh} con lectura reciente; ${coverage ? "cobertura completa" : "cobertura parcial"}` : "No equivale a cero actividad."} />
        <Card label="Atención pendiente verificada" value={demo ? "No conectado" : summary ? summary.pending : "Sin dato vigente"} sub={summary?.oldestPending ? `La espera más antigua inició hace ${elapsedSince(summary.oldestPending)}` : "Sólo mensajes entrantes sin respuesta posterior observada."} strong={summary?.pending > 0} />
        <Card label="Por revisar / datos insuficientes" value={demo ? "No conectado" : summary ? `${summary.review} / ${summary.insufficient}` : "Sin dato vigente"} sub="No constituyen incumplimiento ni oportunidad calificada." />
        <Card label="Prospectos nuevos calificados" value="Sin dato verificable" sub="Conversación abierta no demuestra alta reciente ni calificación comercial." />
        <Card label="Visitas solicitadas / agendadas / realizadas" value="Sin dato comparable" sub="Las citas actuales de InmoAdmin no están clasificadas de forma completa por Ventas y Rentas." />
        <Card label="Ofertas / negociaciones / cierres" value="Sin dato comparable" sub="Requieren etapa y operación comercial estructuradas." />
        <Card label="Oportunidades registradas" value={demo || !opportunityCount ? "Sin registro verificable" : opportunityCount} sub="No equivale al número real de oportunidades comerciales." />
        {isDirection && <Card label="Relaciones exactas en esta muestra" value={context?.ok ? context.verifiedClientLinks : "Sin dato"} sub={context?.ok ? `${context.verifiedAppointments} con cita · ${context.verifiedOpportunities} con oportunidad · ${context.verifiedClosures} con cierre enlazado` : "No equivale a cero."} />}
        {isDirection && <Card label="Coincidencias exactas del ciclo" value={review?.ok ? review.auditedTotal ?? review.counts.total : context?.ok ? context.globalCandidateCount ?? "Sin dato" : "Sin dato"} sub={review?.ok ? `${review.counts.total} listadas con lectura vigente · ${review.counts.pending} pendientes · ${review.counts.confirmed} confirmadas · ${review.counts.rejected} descartadas.` : "Las coincidencias requieren confirmación humana; aún no hay lectura completa de decisiones."} />}
        {isDirection && <Card label="Pipeline / comisiones" value={demo || !opportunityCount || !management.pipeline ? "Sin monto verificado" : fmtMoney(management.pipeline)} sub="Sólo oportunidades con comisión estimada registrada." />}
      </div>
      <Panel style={{ marginTop: 14 }}>
        <h3 style={{ margin: "0 0 6px", fontSize: 17 }}>Atender primero</h3>
        {!summary && <p style={muted}>La lectura comercial actual no está disponible; no se asume ausencia de pendientes.</p>}
        {summary && summary.priorities.length === 0 && <p style={muted}>Sin pendientes verificados dentro de la cobertura reciente. Revisa también los casos por confirmar.</p>}
        <div style={{ display: "grid", gap: 8 }}>
          {summary?.priorities.map((row) => { const detail = contextById.get(row.contactId); return <div key={row.contactId} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 10, overflowWrap: "anywhere" }}>
            <strong>{row.contactName || `Contacto ${row.contactId}`}</strong> · {row.assigneeName || "Responsable no verificado"} · espera {elapsedSince(row.waitingSince)}
            <div style={muted}>Evidencia: último entrante {fmtDateTimeShort(row.lastInboundAt)} sin respuesta posterior observada.</div>
            {detail && <div style={muted}>Interés: {evidenceText(detail.intent)} · Propiedad: {detail.property ? `${detail.property.code} · ${detail.property.title} (${detail.property.source.replaceAll("_", " ")})` : "Sin ficha vinculada"} · Zona: {evidenceText(detail.zone)} · Presupuesto: {detail.budget ? `${fmtMoney(detail.budget.value)} (${detail.budget.source.replaceAll("_", " ")})` : "Sin dato"} · Etapa: {evidenceText(detail.stage)}</div>}
            <div style={muted}>Siguiente acción: {detail?.nextAction ? evidenceText(detail.nextAction) : row.nextAction}{detail?.followUpAt ? ` · Fecha registrada: ${fmtDateTimeShort(detail.followUpAt)}` : " · Sin fecha confirmada"}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
              {row.respondDeepLink && <a href={row.respondDeepLink} target="_blank" rel="noopener noreferrer">Revisar en Respond.io</a>}
              {!demo && <button onClick={() => onOpenJournal(row, "note")} style={secondaryButtonStyle}>Registrar nota</button>}
              {!demo && row.canIntervene && <button onClick={() => onOpenJournal(row, "intervention")} style={secondaryButtonStyle}>Registrar intervención</button>}
            </div>
          </div>; })}
        </div>
      </Panel>
      <Panel style={{ marginTop: 14 }}>
        <h3 style={{ margin: "0 0 6px", fontSize: 17 }}>Negocios observados · muestra acotada</h3>
        <p style={muted}>Lectura de hasta 20 conversaciones entre pendientes y recientes{isDirection ? ", además de candidatos por teléfono exacto" : ""}. Las menciones del cliente no son oportunidades calificadas ni operaciones. Sin mensajes completos almacenados. Última lectura: {context?.readAt ? fmtDateTimeShort(context.readAt) : "no disponible"}.</p>
        {!context?.ok && <p style={muted}>Contexto no disponible; no significa cero oportunidades.</p>}
        {context?.ok && !observedOpportunities.length && <p style={muted}>La muestra no aportó señales comerciales suficientes. No se interpreta como ausencia de negocios.</p>}
        <div style={{ display: "grid", gap: 8 }}>
          {observedOpportunities.map((detail) => { const row = live?.contacts?.find((item) => item.contactId === detail.contactId); return <div key={detail.contactId} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 10, overflowWrap: "anywhere" }}>
            <strong>{row?.contactName || `Contacto ${detail.contactId}`}</strong> · {row?.assigneeName || "Responsable no verificado"} · {row?.status === "atencion_pendiente_verificada" ? "Atención pendiente verificada" : row?.status === "resuelto" ? "Atención observada" : "Estado por confirmar"}
            <div style={muted}>{evidenceText(detail.intent)} · {detail.property ? `${detail.property.code} · ${detail.property.title}` : detail.propertyCodeUnverified ? `Código ${detail.propertyCodeUnverified} sin ficha publicada verificada` : "Propiedad sin vincular"} · {evidenceText(detail.zone)} · {detail.budget ? fmtMoney(detail.budget.value) : "Presupuesto sin dato"}</div>
            <div style={muted}>Etapa: {evidenceText(detail.stage)} · Acción: {evidenceText(detail.nextAction)} · Fecha: {detail.followUpAt ? fmtDateTimeShort(detail.followUpAt) : "sin fecha confirmada"}</div>
            <div style={muted}>{isDirection ? `${detail.appointment ? `Cita registrada: ${detail.appointment.status || "sin estado"}` : "Sin cita enlazada"} · ${detail.opportunity ? `Oportunidad registrada: ${detail.opportunity.stage || "sin etapa"}` : "Sin oportunidad enlazada"}` : "Vínculos de citas y oportunidades no consultados en esta vista"} · Cobertura: {detail.coverage.replaceAll("_", " ")}</div>
            {isDirection && <CommercialChain detail={detail} onConfirmLink={onConfirmLink} onConfirmAppointment={onConfirmAppointment} />}
            {row?.respondDeepLink && <a href={row.respondDeepLink} target="_blank" rel="noopener noreferrer">Revisar en Respond.io</a>}
          </div>; })}
        </div>
      </Panel>
      {summary && <Panel style={{ marginTop: 14 }}>
        <h3 style={{ margin: "0 0 6px", fontSize: 17 }}>Equipo · atención observada</h3>
        <p style={muted}>Conteos de conversaciones con lectura reciente; no miden productividad ni incumplimiento. IA y atención humana no se equiparan.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 8 }}>
          {summary.advisors.map((advisor) => {
            const structured = (data?.advisorRows || []).find((row) => row.id === advisor.id);
            return <div key={advisor.id} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 10 }}>
              <strong>{advisor.name}</strong><div style={muted}>{advisor.active} abiertas · {advisor.pending} pendientes verificados · {advisor.attended} con respuesta humana verificada · {advisor.review} por revisar</div>
              <div style={muted}>InmoAdmin: {structured?.citasEffective == null ? "citas sin dato comparable" : `${structured.citasEffective} citas totales sin clasificación comercial completa`} · {structured?.summary?.overdueActions == null ? "seguimientos sin dato" : `${structured.summary.overdueActions} seguimientos vencidos registrados`}</div>
            </div>;
          })}
        </div>
      </Panel>}
    </section>
  );
}

function LoginPanel() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const login = async (event) => {
    event.preventDefault();
    setError("");
    const { error: loginError } = await supabase.auth.signInWithPassword({ email, password });
    if (loginError) setError(loginError.message);
  };
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f4f5f7", fontFamily: "system-ui" }}>
      <form onSubmit={login} style={{ width: "min(420px, calc(100vw - 32px))", background: "#fff", border: "1px solid #e5e7eb", borderRadius: 16, padding: 24, boxShadow: "0 20px 50px rgba(17,24,39,.08)" }}>
        <Badge variant="alta">ENTORNO DEV / PREVIEW</Badge>
        <h1 style={{ margin: "14px 0 8px", fontSize: 26, color: "#111827" }}>Iniciar sesión de prueba</h1>
        <p style={{ margin: "0 0 18px", color: "#6b7280", fontSize: 13 }}>Usa únicamente usuarios autorizados para este entorno.</p>
        <label style={{ display: "block", fontSize: 12, fontWeight: 900, color: "#374151", marginBottom: 6 }}>Email</label>
        <input value={email} onChange={(e) => setEmail(e.target.value)} style={inputStyle} />
        <label style={{ display: "block", fontSize: 12, fontWeight: 900, color: "#374151", margin: "12px 0 6px" }}>Contraseña</label>
        <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" style={inputStyle} />
        {error && <p style={{ color: "#991b1b", fontSize: 12 }}>{error}</p>}
        <button type="submit" style={{ ...buttonStyle, width: "100%", marginTop: 16 }}>Entrar</button>
      </form>
    </main>
  );
}

const inputStyle = { width: "100%", boxSizing: "border-box", border: "1px solid #d1d5db", borderRadius: 10, padding: "10px 12px", fontSize: 14 };
const buttonStyle = { border: "none", background: brand.red, color: "#fff", borderRadius: 10, padding: "10px 14px", fontSize: 13, fontWeight: 900, cursor: "pointer" };
const secondaryButtonStyle = { ...buttonStyle, background: "#f9fafb", color: "#374151", border: "1px solid #e5e7eb" };
const ghostLinkStyle = { color: "#374151", textDecoration: "none", border: "1px solid #e5e7eb", background: "#fff", borderRadius: 10, padding: "10px 12px", fontSize: 13, fontWeight: 900 };

function fmtPct(value) {
  if (value === null || value === undefined) return "—";
  return `${Number(value || 0).toFixed(1).replace(".0", "")}%`;
}

function kpiTone(value) {
  if (value === null || value === undefined) return "normal";
  if (value < 40) return "critica";
  if (value < 70) return "alta";
  return "bajo";
}

function reviewDefaultDate() {
  const date = new Date();
  date.setDate(date.getDate() + 2);
  return date.toISOString().slice(0, 10);
}

const interventionStatusLabels = {
  pendiente: "Pendiente",
  en_seguimiento: "En seguimiento",
  corregida: "Corregida",
  sin_mejora: "Sin mejora",
  cerrada_decision_tomada: "Cerrada / decisión tomada",
};

const interventionSignalLabels = {
  active: { label: "Señal activa", variant: "critica" },
  resolved: { label: "Señal resuelta", variant: "bajo" },
  undetermined: { label: "No se puede determinar", variant: "normal" },
};

export default function WorkCenterView({ type = "advisor", demoData = null, demoProfile = null }) {
  const isVisualDemo = Boolean(demoData && demoProfile);
  const [session, setSession] = useState(isVisualDemo ? { user: { id: demoProfile.id }, access_token: "synthetic-preview" } : null);
  const [profile, setProfile] = useState(demoProfile);
  const [loading, setLoading] = useState(!isVisualDemo);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState(demoData);
  const [selectedAdvisor, setSelectedAdvisor] = useState("");
  const [filter, setFilter] = useState("todos");
  const [interventionDraft, setInterventionDraft] = useState(null);
  const [rowInterventionDraft, setRowInterventionDraft] = useState(null);
  const [citaDetail, setCitaDetail] = useState(null);
  const [savingIntervention, setSavingIntervention] = useState(false);
  const [rowInterventionMessage, setRowInterventionMessage] = useState(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [syncNotice, setSyncNotice] = useState(null);
  const [respondSyncProgress, setRespondSyncProgress] = useState(null);
  const [liveCommercial, setLiveCommercial] = useState(null);
  const [commercialContext, setCommercialContext] = useState(null);
  const [clientIdentityReview, setClientIdentityReview] = useState(null);
  const [liveLimit, setLiveLimit] = useState(100);
  const [liveStatusFilter, setLiveStatusFilter] = useState("todos");
  const [liveAdvisorFilter, setLiveAdvisorFilter] = useState("todos");
  const lastDirectReadAt = useRef(0);
  const lastContextReadAt = useRef(0);
  const lastIdentityReadAt = useRef(0);
  const [highlightedIntervention, setHighlightedIntervention] = useState(null);
  const [contactJournal, setContactJournal] = useState(null);
  const [journalHistory, setJournalHistory] = useState(null);
  const [journalLoading, setJournalLoading] = useState(false);
  const [journalSaving, setJournalSaving] = useState(false);
  const [journalMessage, setJournalMessage] = useState(null);
  const [historyContactId, setHistoryContactId] = useState("");

  useEffect(() => {
    if (isVisualDemo) return undefined;
    supabase.auth.getSession().then(({ data: { session: current } }) => setSession(current));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, current) => setSession(current));
    return () => subscription.unsubscribe();
  }, [isVisualDemo]);

  useEffect(() => {
    if (!isVisualDemo && !isPreviewUi && !session) {
      const timer = setTimeout(() => { window.location.href = "/"; }, 300);
      return () => clearTimeout(timer);
    }
  }, [isVisualDemo, session]);

  useEffect(() => {
    if (isVisualDemo) return;
    if (!session?.user?.id) {
      setProfile(null);
      setLoading(false);
      return;
    }
    supabase
      .from("profiles")
      .select("id, email, full_name, role_id, active")
      .eq("id", session.user.id)
      .maybeSingle()
      .then(({ data: perfil }) => setProfile(perfil));
  }, [isVisualDemo, session?.user?.id]);

  const isManagerView = type === "manager";
  const canUseManager = ["admin", "gerente_ventas"].includes(profile?.role_id);
  const canViewManager = canUseManager || profile?.role_id === "consultora_negocios";
  const isUnassignedSelected = selectedAdvisor === "__unassigned";
  const mode = isManagerView ? (selectedAdvisor && !isUnassignedSelected ? "supervise" : "management") : "mine";
  const canRegisterSupervision = !isVisualDemo && isManagerView && canUseManager && !isUnassignedSelected;
  const canRunRespondIncremental = isManagerView
    && !isVisualDemo
    && profile?.role_id === "admin"
    && data?.capabilities?.respondIncrementalWorkerEnabled === true;
  const canRunRespondFullReconciliation = false;
  const liveSummary = useMemo(() => executiveLiveSummary(liveCommercial), [liveCommercial]);
  const visibleLiveContacts = useMemo(() => (liveCommercial?.contacts || []).filter((row) =>
    (liveStatusFilter === "todos" || row.status === liveStatusFilter)
    && ((selectedAdvisor || liveAdvisorFilter) === "todos" || !(selectedAdvisor || liveAdvisorFilter)
      || (row.assigneeId || "__unassigned") === (selectedAdvisor || liveAdvisorFilter))
  ), [liveCommercial, liveStatusFilter, liveAdvisorFilter, selectedAdvisor]);

  const loadContactJournal = async (contactId, accessToken = session?.access_token) => {
    if (!accessToken) throw new Error("Inicia sesión para consultar el historial.");
    const response = await fetch(`/api/ejecutivo/respond-contact-journal?contactId=${encodeURIComponent(contactId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "No se pudo consultar el historial.");
    return result;
  };

  const openContactJournal = async (contact, kind = "note") => {
    if (isVisualDemo || !canUseManager) return;
    setContactJournal({ contact, kind, observation: "", agreedAction: "", reviewOn: "", readOnly: true });
    setJournalHistory(null);
    setJournalMessage(null);
    setJournalLoading(true);
    try {
      const history = await loadContactJournal(contact.contactId);
      setJournalHistory(history);
      setContactJournal((current) => current ? { ...current, contact: history.contact,
        readOnly: !history.contact.canWriteNote } : current);
    } catch (error) {
      setJournalMessage({ type: "error", text: error.message });
    } finally {
      setJournalLoading(false);
    }
  };

  const openHistoryById = async () => {
    const contactId = historyContactId.trim();
    if (!/^\d{1,20}$/.test(contactId) || isVisualDemo || !canUseManager) return;
    await openContactJournal({ contactId, contactName: null, assigneeName: null, canIntervene: false }, "note");
  };

  const saveContactJournal = async () => {
    if (!contactJournal || journalSaving || !session?.access_token) return;
    setJournalSaving(true);
    setJournalMessage(null);
    try {
      const response = await fetch("/api/ejecutivo/respond-contact-journal", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ contactId: contactJournal.contact.contactId, kind: contactJournal.kind,
          observation: contactJournal.observation, agreedAction: contactJournal.agreedAction,
          reviewOn: contactJournal.reviewOn || null }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "No se pudo guardar el registro.");
      const history = await loadContactJournal(contactJournal.contact.contactId);
      setJournalHistory(history);
      setJournalMessage({ type: "success", text: result.duplicate
        ? "Ya existe una intervención activa para este contacto; se muestra en el historial."
        : contactJournal.kind === "note" ? "Nota ordinaria guardada." : "Intervención formal registrada." });
      setContactJournal((current) => current ? ({ ...current, contact: history.contact,
        readOnly: !history.contact.canWriteNote, observation: "", agreedAction: "", reviewOn: "" }) : current);
      await loadData({ silent: true });
    } catch (error) {
      setJournalMessage({ type: "error", text: error.message || "No se pudo guardar el registro." });
    } finally {
      setJournalSaving(false);
    }
  };

  const openCartera = (advisorId) => {
    setSelectedAdvisor(advisorId);
    setLiveAdvisorFilter(advisorId || "todos");
    setLiveStatusFilter("todos");
    setLiveLimit(100);
    setTimeout(() => document.getElementById("conversaciones-cartera")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  };

  const loadData = useCallback(async ({ silent = false, accessToken = session?.access_token } = {}) => {
    if (isVisualDemo) return;
    if (!accessToken || !profile) return;
    if (isManagerView && !canViewManager) {
      setLoading(false);
      setError("Supervisión no autorizada.");
      return;
    }
    if (!silent) {
      setLoading(true);
      setError("");
      setSyncNotice(null);
    }
    try {
      const params = new URLSearchParams();
      if (isManagerView) params.set("mode", selectedAdvisor && selectedAdvisor !== "__unassigned" ? "supervise" : "management");
      else params.set("mode", "mine");
      if (selectedAdvisor && selectedAdvisor !== "__unassigned") params.set("target", selectedAdvisor);
      const res = await fetch(`/api/ejecutivo/work-center?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "No se pudo cargar la vista.");
      setData(json);
      setLastUpdatedAt(new Date().toISOString());
      setLastSyncedAt(json?.managementSummary?.respondLastSyncedAt || json?.summary?.respondLastSyncedAt || null);
      if (isManagerView && canUseManager
          && (!silent || Date.now() - lastDirectReadAt.current >= 5 * 60_000)) {
        lastDirectReadAt.current = Date.now();
        try {
          const directResponse = await fetch("/api/ejecutivo/respond-commercial-live", {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (directResponse.ok) setLiveCommercial(await directResponse.json());
          else setLiveCommercial({ ok: false, error: "La lectura comercial actual no está disponible." });
        } catch {
          setLiveCommercial({ ok: false, error: "No se pudo consultar la actualización comercial; no asumas que no hay pendientes." });
        }
      }
      if (isManagerView && canUseManager
          && (!silent || Date.now() - lastContextReadAt.current >= 15 * 60_000)) {
        lastContextReadAt.current = Date.now();
        try {
          const contextResponse = await fetch("/api/ejecutivo/respond-commercial-context", {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (contextResponse.ok) setCommercialContext(await contextResponse.json());
          else setCommercialContext({ ok: false });
        } catch {
          setCommercialContext({ ok: false });
        }
      }
      if (isManagerView && profile.role_id === "admin"
          && (!silent || Date.now() - lastIdentityReadAt.current >= 15 * 60_000)) {
        lastIdentityReadAt.current = Date.now();
        try {
          const reviewResponse = await fetch("/api/ejecutivo/respond-client-review", {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const reviewJson = await reviewResponse.json();
          setClientIdentityReview(reviewResponse.ok ? reviewJson : { ok: false, error: reviewJson.error });
        } catch {
          setClientIdentityReview({ ok: false, error: "No se pudo consultar la revisión de identidades." });
        }
      }
    } catch (err) {
      setError(err.message || "Error inesperado.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, [isManagerView, isVisualDemo, canUseManager, profile, selectedAdvisor, session?.access_token]);

  const confirmCommercialLink = useCallback(async (detail, nextAction, followUpAt) => {
    if (!session?.access_token || profile?.role_id !== "admin") throw new Error("Confirmación no autorizada.");
    const response = await fetch("/api/ejecutivo/respond-commercial-link", {
      method: "POST", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ contactId: detail.contactId, clientId: detail.client?.id, nextAction, followUpAt }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || "No se confirmó la relación.");
    lastContextReadAt.current = 0;
    await loadData({ silent: true });
  }, [loadData, profile?.role_id, session?.access_token]);

  const decideClientIdentity = useCallback(async (row, decision) => {
    if (!session?.access_token || profile?.role_id !== "admin") throw new Error("Decisión no autorizada.");
    const response = await fetch("/api/ejecutivo/respond-client-review", {
      method: "POST", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ contactId: row.contactId, clientId: row.clientId, decision }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || "No se guardó la decisión.");
    lastIdentityReadAt.current = 0;
    lastContextReadAt.current = 0;
    await loadData({ silent: true });
  }, [loadData, profile?.role_id, session?.access_token]);

  const confirmCommercialAppointment = useCallback(async (detail, appointmentId) => {
    if (!session?.access_token || profile?.role_id !== "admin") throw new Error("Confirmación no autorizada.");
    const response = await fetch("/api/ejecutivo/respond-commercial-appointment-link", {
      method: "POST", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ contactId: detail.contactId, opportunityId: detail.opportunity?.id, appointmentId }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || "No se vinculó la cita.");
    lastContextReadAt.current = 0;
    await loadData({ silent: true });
  }, [loadData, profile?.role_id, session?.access_token]);

  useEffect(() => {
    if (profile) loadData();
  }, [loadData, profile]);

  useEffect(() => {
    if (isVisualDemo || !isManagerView || !profile || !session?.access_token) return undefined;
    return subscribeVisibleRefresh({
      refresh: () => loadData({ silent: true }),
    });
  }, [isManagerView, isVisualDemo, loadData, profile, session?.access_token]);

  const consolidatedItems = useMemo(() => consolidateWorkItems(data?.workList || [])
    .map((item) => ({ ...item, attention: classifyCommercialAttention(item) })), [data?.workList]);
  const scopedConsolidatedItems = useMemo(() => (
    isUnassignedSelected ? consolidatedItems.filter((item) => !item.ownerId)
      : isVisualDemo && selectedAdvisor ? consolidatedItems.filter((item) => item.ownerId === selectedAdvisor)
        : consolidatedItems
  ), [consolidatedItems, isUnassignedSelected, isVisualDemo, selectedAdvisor]);
  const visibleItems = useMemo(() => filterItems(scopedConsolidatedItems, filter), [scopedConsolidatedItems, filter]);
  const prioritySummaries = useMemo(() => priorityGroups(scopedConsolidatedItems), [scopedConsolidatedItems]);
  const attentionCounts = useMemo(() => ({
    gerencia: scopedConsolidatedItems.filter((item) => item.attention?.kind === "gerencia").length,
    impulso: scopedConsolidatedItems.filter((item) => item.attention?.kind === "impulso").length,
    asesor: scopedConsolidatedItems.filter((item) => item.attention?.kind === "asesor").length,
  }), [scopedConsolidatedItems]);
  const currentInterventions = (data?.interventions || []).filter((item) => item.signalState?.state !== "resolved" && ACTIVE_INTERVENTION_STATUSES.has(item.status));
  const resolvedInterventions = (data?.interventions || []).filter((item) => item.signalState?.state === "resolved" || !ACTIVE_INTERVENTION_STATUSES.has(item.status));
  const title = isManagerView ? "Mi Gerencia" : "Mi Trabajo";
  const advisorById = useMemo(() => new Map((data?.advisorRows || []).map((advisor) => [advisor.id, advisor])), [data?.advisorRows]);
  const targetName = (isVisualDemo && selectedAdvisor ? advisorById.get(selectedAdvisor)?.name : null)
    || data?.target?.full_name || data?.target?.email || "";
  const selectedWorkItemId = rowInterventionDraft?.item?.id || citaDetail?.id || null;

  const openIntervention = (payload) => {
    const advisor = advisorById.get(payload.advisorId) || {};
    const signalType = payload.primarySignalKey || payload.signalKeys?.[0] || "revision_gerencial";
    setInterventionDraft({
      advisorId: payload.advisorId,
      advisorName: payload.advisorName || advisor.name || "Asesor",
      reason: payload.reason || payload.indicators?.join(" + ") || payload.why?.join(" + ") || "Revisión gerencial",
      agreedAction: payload.recommendedAction || "revisar cartera",
      reviewOn: reviewDefaultDate(),
      notes: "",
      indicators: payload.indicators || payload.why || [],
      contextKey: payload.contextKey || `advisor:${payload.advisorId}:signal:${signalType}`,
      signalType,
      advisorSnapshot: payload.advisorSnapshot || null,
    });
  };

  const openInterventionFollowUp = (id) => {
    setHighlightedIntervention(id);
    setTimeout(() => {
      document.getElementById(`intervention-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
  };

  const postRespondSync = async (payload) => {
    const res = await fetch("/api/ejecutivo/respond-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) {
      const error = new Error(json.error || "No se pudo sincronizar Respond.io.");
      error.result = json.result || null;
      throw error;
    }
    return json.result || {};
  };

  const runRespondFullSync = async () => {
    if (!session?.access_token || !canRunRespondFullReconciliation || syncing) return;
    setSyncing(true);
    setError("");
    setSyncNotice(null);
    setRespondSyncProgress(null);
    try {
      let result = await postRespondSync({ action: "start" });
      setRespondSyncProgress(result);
      let guard = 0;
      while (result?.status === "running" && !result?.coverageComplete && guard < 200) {
        guard += 1;
        result = await postRespondSync({ action: "continue", runId: result.runId });
        setRespondSyncProgress(result);
        if (result?.status === "failed") throw new Error(result.lastError || "La sincronización falló.");
      }
      if (guard >= 200) throw new Error("La sincronización se detuvo por límite de lotes.");
      if (result?.status === "failed") throw new Error(result.lastError || "La sincronización falló.");
      await loadData();
      setSyncNotice("Sincronización Respond.io completada correctamente.");
    } catch (err) {
      setError(err.message || "No se pudo sincronizar Respond.io.");
      if (err.result) setRespondSyncProgress(err.result);
    } finally {
      setSyncing(false);
    }
  };

  const runRespondIncrementalSync = async () => {
    if (!session?.access_token || !canRunRespondIncremental || syncing) return;
    setSyncing(true);
    setError("");
    setSyncNotice(null);
    setRespondSyncProgress(null);
    try {
      const res = await fetch("/api/cron/respond-webhook-worker", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        const failures = json?.result?.contactsFailed;
        throw new Error(failures
          ? `La actualización terminó con ${failures} contacto(s) pendiente(s) de reintento.`
          : json.error || "No se pudieron actualizar las conversaciones.");
      }
      await loadData();
      const processed = json?.result?.contactsProcessed || 0;
      const events = json?.result?.eventsProcessed || 0;
      setSyncNotice(`Actualización incremental completada: ${processed} contacto(s), ${events} evento(s).`);
    } catch (err) {
      setError(err.message || "No se pudieron actualizar las conversaciones.");
    } finally {
      setSyncing(false);
    }
  };

  const openRowIntervention = (item) => {
    const active = findActiveInterventionForItem(item, data?.interventions || []);
    if (active?.id) {
      openInterventionFollowUp(active.id);
      return;
    }
    setError("");
    setRowInterventionMessage(null);
    setRowInterventionDraft({
      item,
      advisorId: item.ownerId,
      advisorName: item.ownerName || advisorById.get(item.ownerId)?.name || "Asesor",
      reason: interventionReasonForItem(item),
      agreedAction: recommendedActionForItem(item),
      reviewOn: reviewDefaultDate(),
      notes: "",
    });
    setTimeout(() => document.getElementById("row-intervention-note")?.focus(), 80);
  };

  const closeRowIntervention = () => {
    setRowInterventionDraft(null);
    setRowInterventionMessage(null);
  };

  const sendInterventionRequest = async ({ method, body }) => {
    const result = await requestManagementIntervention({
      accessToken: session?.access_token,
      method,
      body,
      refreshSession: () => supabase.auth.refreshSession(),
    });
    if (result.refreshedSession) setSession(result.refreshedSession);
    return result;
  };

  const submitIntervention = async () => {
    if (!interventionDraft || !session?.access_token) return;
    setSavingIntervention(true);
    setError("");
    try {
      const { response: res, json, refreshedSession } = await sendInterventionRequest({
        method: "POST",
        body: {
          advisorProfileId: interventionDraft.advisorId,
          reason: interventionDraft.reason,
          agreedAction: interventionDraft.agreedAction,
          reviewOn: interventionDraft.reviewOn || null,
          notes: interventionDraft.notes,
          indicators: {
            contextKey: interventionDraft.contextKey,
            signalType: interventionDraft.signalType,
            labels: interventionDraft.indicators,
            uiSnapshot: interventionDraft.advisorSnapshot,
          },
        },
      });
      if (!res.ok) throw new Error(json.error || "No se pudo registrar la intervención.");
      setInterventionDraft(null);
      if (json.duplicate && json.intervention?.id) setHighlightedIntervention(json.intervention.id);
      await loadData({ accessToken: refreshedSession?.access_token || session.access_token });
    } catch (err) {
      setError(err.message || "No se pudo registrar la intervención.");
    } finally {
      setSavingIntervention(false);
    }
  };

  const submitRowIntervention = async () => {
    if (!rowInterventionDraft || !session?.access_token || savingIntervention) return;
    if (!rowInterventionDraft.advisorId) {
      setRowInterventionMessage({ type: "error", text: "Esta fila no tiene asesor responsable. Primero debe revisarse la asignación." });
      return;
    }
    setSavingIntervention(true);
    setRowInterventionMessage(null);
    try {
      const item = rowInterventionDraft.item;
      const indicators = {
        contextKey: interventionContextKey(item),
        signalType: (item.types || item.signals || [item.type]).find(Boolean) || "revision",
        sourceItemId: item.id,
        opportunityId: item.opportunityId || null,
        citaId: item.citaId || null,
        respondContactId: item.respondContactId || null,
        signals: item.signals || item.types || [],
        risk: item.risk || null,
        stage: item.stage || null,
      };
      const contextLines = [
        rowInterventionDraft.notes ? `Nota: ${rowInterventionDraft.notes}` : null,
        `Cliente: ${cleanContactName(item.client)}`,
        item.property ? `Propiedad: ${item.property}` : null,
        `Asesor: ${rowInterventionDraft.advisorName}`,
        `Etapa: ${labelize(item.stage)}`,
        `Riesgo: ${labelize(item.risk || "normal")}`,
        `Próxima acción registrada: ${displayAction(item.nextAction, item)}`,
        `Contexto: ${interventionContextKey(item)}`,
      ].filter(Boolean).join("\n");

      const { response: res, json, refreshedSession } = await sendInterventionRequest({
        method: "POST",
        body: {
          advisorProfileId: rowInterventionDraft.advisorId,
          reason: rowInterventionDraft.reason,
          agreedAction: rowInterventionDraft.agreedAction,
          reviewOn: rowInterventionDraft.reviewOn || null,
          notes: contextLines,
          indicators,
        },
      });
      if (!res.ok) throw new Error(json.error || "No se pudo registrar la intervención.");
      const interventionId = json.intervention?.id;
      setRowInterventionMessage({ type: "success", text: json.duplicate ? "Ya existía una intervención activa para esta operación. Abrí el seguimiento." : "Intervención registrada correctamente." });
      if (interventionId) setHighlightedIntervention(interventionId);
      await loadData({ accessToken: refreshedSession?.access_token || session.access_token });
      setTimeout(() => {
        if (interventionId) openInterventionFollowUp(interventionId);
        setRowInterventionDraft(null);
      }, 500);
    } catch (err) {
      setRowInterventionMessage({ type: "error", text: err.message || "No se pudo registrar la intervención. Intenta nuevamente." });
    } finally {
      setSavingIntervention(false);
    }
  };

  const updateInterventionStatus = async (id, status, notes = "") => {
    if (!session?.access_token) return;
    setError("");
    try {
      const { response: res, json, refreshedSession } = await sendInterventionRequest({
        method: "PATCH",
        body: { id, status, notes },
      });
      if (!res.ok) throw new Error(json.error || "No se pudo actualizar la intervención.");
      setHighlightedIntervention(id);
      await loadData({ accessToken: refreshedSession?.access_token || session.access_token });
    } catch (err) {
      setError(err.message || "No se pudo actualizar la intervención.");
    }
  };

  if (!fase2aEnabled) return <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", fontFamily: "system-ui" }}>Módulo no habilitado.</main>;
  if (!session) return isPreviewUi ? <LoginPanel /> : <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", fontFamily: "system-ui" }}>Redirigiendo al inicio de sesión...</main>;
  if (!profile || loading && !data) return <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", fontFamily: "system-ui" }}>Cargando centro de trabajo...</div>;
  if (isManagerView && !canUseManager) {
    return <Layout view="mi_trabajo" profile={profile}><main style={{ padding: 28 }}><Panel><h1>Sin acceso</h1><p>Tu rol no tiene acceso a Mi Gerencia.</p></Panel></main></Layout>;
  }

  const summary = data?.summary || {};
  const management = data?.managementSummary || {};
  const metric = (value, format = (number) => number) => isVisualDemo ? "No conectado" : value == null ? "Sin dato vigente" : format(value);

  return (
    <Layout view={isManagerView ? "mi_gerencia" : "mi_trabajo"} profile={profile} onLogout={() => supabase.auth.signOut()}>
      <Head><title>{`${title} · InmoAdmin`}</title></Head>
      <main style={{ padding: "26px clamp(12px, 3vw, 28px) 44px", width: "100%", minWidth: 0, boxSizing: "border-box" }}>
        <div style={{ maxWidth: 1280, margin: "0 auto" }}>
          <header style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap", marginBottom: 18 }}>
            <div>
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                {isPreviewUi && <Badge variant="alta">ENTORNO DEV / PREVIEW</Badge>}
                {isVisualDemo && <Badge variant="alta">DATOS SINTÉTICOS · SIN CONEXIÓN EN VIVO</Badge>}
              </div>
              <h1 style={{ margin: "12px 0 6px", color: "#111827", fontSize: 32, fontWeight: 950 }}>{title}</h1>
              <p style={{ margin: 0, color: "#6b7280", fontSize: 14, maxWidth: 760 }}>
                {isManagerView
                  ? "Centro de trabajo comercial para priorizar intervenciones y supervisar asesores."
                  : "Centro de trabajo personal: prioridades, seguimientos, citas, oportunidades y conversaciones que requieren accion."}
              </p>
              {mode === "supervise" && <p style={{ margin: "10px 0 0", color: brand.red, fontWeight: 900 }}>Modo Supervisión — viendo a {targetName}</p>}
              {isUnassignedSelected && <p style={{ margin: "10px 0 0", color: brand.red, fontWeight: 900 }}>Revisión gerencial — contactos sin asignar</p>}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {isManagerView && !isVisualDemo && <a href="/ejecutivo/gerencia-ventas" style={ghostLinkStyle}>Ver análisis completo</a>}
              {canRunRespondIncremental && <button onClick={runRespondIncrementalSync} disabled={syncing} style={buttonStyle}>{syncing ? "Actualizando..." : "Actualizar conversaciones"}</button>}
              {canRunRespondFullReconciliation && <button onClick={runRespondFullSync} disabled={syncing} style={secondaryButtonStyle}>{syncing ? "Procesando..." : "Reconciliar todo Respond.io"}</button>}
              {!isVisualDemo && <button onClick={() => loadData()} style={secondaryButtonStyle}>Actualizar indicadores</button>}
            </div>
            <div style={{ flexBasis: "100%", color: "#6b7280", fontSize: 12, textAlign: "right" }}>
              {isVisualDemo ? "Escenarios ficticios para revisión visual · Sin sincronización Respond.io" : `Actualizado: ${fmtDateTimeShort(lastUpdatedAt)} · Última sincronización Respond.io: ${fmtDateTimeShort(lastSyncedAt)}`}
            </div>
          </header>
          {isVisualDemo ? (
            <Panel style={{ marginBottom: 16, borderColor: "#fde68a", background: "#fffbeb" }}>
              <strong>Demostración aislada y de solo lectura.</strong> Los nombres, conversaciones, horarios y resultados son ficticios; no representan prospectos actuales ni desempeño de asesores.
            </Panel>
          ) : <RespondFreshnessNotice lastUpdatedAt={data?.respondFreshness?.lastUpdatedAt} realtime={data?.respondFreshness?.realtime} livePanelActive={isManagerView && canUseManager}/>}

          {isManagerView && canUseManager && <ExecutiveLiveDashboard live={liveCommercial} summary={liveSummary} data={data} demo={isVisualDemo} context={commercialContext} review={clientIdentityReview} isDirection={profile?.role_id === "admin"} onConfirmLink={isVisualDemo || profile?.role_id !== "admin" ? null : confirmCommercialLink} onConfirmAppointment={isVisualDemo || profile?.role_id !== "admin" ? null : confirmCommercialAppointment} onOpenJournal={openContactJournal} />}
          {isManagerView && profile?.role_id === "admin" && !isVisualDemo && <ClientIdentityReview review={clientIdentityReview} onDecision={decideClientIdentity} />}

          {isManagerView && canUseManager && liveCommercial && <details id="conversaciones-cartera" open={Boolean(selectedAdvisor)} style={{ marginBottom: 16 }}><summary style={{ cursor: "pointer", fontWeight: 900, padding: "10px 0" }}>Explorar conversaciones · filtros y detalle{selectedAdvisor ? ` · ${selectedAdvisor === "__unassigned" ? "sin asignar" : advisorById.get(selectedAdvisor)?.name || "asesor"}` : ""}</summary><Panel>
            <h2 style={{ ...h2, fontSize: 20 }}>Conversaciones actuales · Ventas y Rentas</h2>
            <p style={muted}>Actualización en servidor cada cinco minutos, por lotes. Los mensajes se muestran sólo por fecha y dirección; abre Respond.io para leer su contenido. Ninguna señal implica incumplimiento por sí sola.</p>
            <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap", margin: "12px 0" }}>
              <label>Consultar historial por Contact ID<br /><input inputMode="numeric" pattern="[0-9]*" maxLength={20} value={historyContactId} onChange={(event) => setHistoryContactId(event.target.value)} style={{ ...inputStyle, width: 190 }} /></label>
              <button type="button" onClick={openHistoryById} disabled={!/^\d{1,20}$/.test(historyContactId.trim())} style={secondaryButtonStyle}>Abrir historial</button>
              <span style={muted}>También funciona si la conversación comercial ya se cerró; no permite registrar nuevas acciones en ella.</span>
            </div>
            {!liveCommercial.ok ? <p role="status">{liveCommercial.error}</p> : <>
              <p style={muted}>{liveCommercial.total} conversaciones observadas abiertas en su última lectura · {liveCommercial.fresh} con lectura reciente (hasta dos horas) · Último lote: {fmtDateTimeShort(liveCommercial.lastRun?.finished_at || liveCommercial.lastRun?.started_at)} · {liveCommercial.lastCompleteCycleAt ? `Último recorrido completo: ${fmtDateTimeShort(liveCommercial.lastCompleteCycleAt)}` : "Primer recorrido aún incompleto"}. {liveCommercial.truncated ? "La vista alcanzó su límite de 10,000 registros; revisar cobertura." : ""}</p>
              <p style={{ ...muted, fontWeight: 700 }}>
                {liveCommercial.contacts.filter((row) => row.status === "atencion_pendiente_verificada").length} pendientes observados · {liveCommercial.contacts.filter((row) => row.status === "requiere_revision").length} por revisar · {liveCommercial.contacts.filter((row) => row.status === "datos_insuficientes").length} con datos insuficientes · {liveCommercial.contacts.filter((row) => row.status === "resuelto").length} atendidos en la lectura
              </p>
              {liveCommercial.lastRun?.status === "failed" && <p role="status" style={{ color: brand.red }}>El último lote falló. Los registros antiguos se marcan como datos insuficientes; esto no significa cero actividad.</p>}
              {!liveCommercial.total && <p role="status">Aún no hay una lectura comercial completa. Esto no equivale a cero conversaciones activas.</p>}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "10px 0" }}>
                <label>Estado <select value={liveStatusFilter} onChange={(event) => { setLiveStatusFilter(event.target.value); setLiveLimit(100); }} style={{ ...inputStyle, width: "auto" }}>
                  <option value="todos">Todos</option><option value="atencion_pendiente_verificada">Pendiente verificado</option><option value="requiere_revision">Por revisar</option><option value="datos_insuficientes">Datos insuficientes</option><option value="resuelto">Atendido</option>
                </select></label>
                <label>Responsable <select value={selectedAdvisor || liveAdvisorFilter} onChange={(event) => { setSelectedAdvisor(""); setLiveAdvisorFilter(event.target.value); setLiveLimit(100); }} style={{ ...inputStyle, width: "auto" }}>
                  <option value="todos">Todos</option><option value="__unassigned">Sin asignar</option>
                  {selectedAdvisor && selectedAdvisor !== "__unassigned" && !liveSummary?.advisors.some((advisor) => advisor.id === selectedAdvisor) && <option value={selectedAdvisor}>{advisorById.get(selectedAdvisor)?.name || "Asesor seleccionado"}</option>}
                  {liveSummary?.advisors.map((advisor) => <option key={advisor.id} value={advisor.id}>{advisor.name}</option>)}
                </select></label>
              </div>
              {selectedAdvisor && visibleLiveContacts.length === 0 && <p role="status" style={muted}>No hay conversaciones abiertas observadas para esta cartera en la lectura actual. Esto no equivale a cero clientes históricos; la lista estructurada de abajo puede tener otra cobertura.</p>}
              <div style={{ display: "grid", gap: 10 }}>
                {visibleLiveContacts.slice(0, liveLimit).map((contact) => <div key={contact.contactId} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 12 }}>
                  <strong>{contact.contactName || `Contacto ${contact.contactId}`}</strong> · {contact.assigneeName || "Responsable no verificado"}
                  <div style={muted}>ID {contact.contactId} · Último mensaje {contact.lastMessageDirection || "desconocido"} {contact.lastMessageAt ? `(${fmtDateTimeShort(contact.lastMessageAt)})` : "(sin fecha verificable)"} · Lectura: {fmtDateTimeShort(contact.checkedAt)}</div>
                  {contact.waitingSince && <div style={muted}>Tiempo desde el último entrante sin respuesta posterior observada: {elapsedSince(contact.waitingSince)}</div>}
                  {!contact.waitingSince && contact.lastMessageDirection === "entrante" && contact.lastInboundAt && <div style={muted}>Antigüedad del último entrante: {elapsedSince(contact.lastInboundAt)} · No se considera pendiente verificado.</div>}
                  <div><strong>{contact.status === "atencion_pendiente_verificada" ? "Atención pendiente observada" : contact.status === "resuelto" ? "Resuelto en la lectura actual" : contact.status === "requiere_revision" ? "Requiere revisión" : "Datos insuficientes"}</strong> · {contact.reason}</div>
                  <div style={muted}>Siguiente acción: {contact.nextAction}</div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
                    {contact.respondDeepLink && <a href={contact.respondDeepLink} target="_blank" rel="noopener noreferrer">Abrir conversación en Respond.io</a>}
                    {!isVisualDemo && <button onClick={() => openContactJournal(contact, "note")} style={secondaryButtonStyle}>Registrar nota · historial</button>}
                    {!isVisualDemo && contact.canIntervene && <button onClick={() => openContactJournal(contact, "intervention")} style={buttonStyle}>Registrar intervención</button>}
                  </div>
                </div>)}
              </div>
              {visibleLiveContacts.length > liveLimit && <button style={{ ...secondaryButtonStyle, marginTop: 12 }} onClick={() => setLiveLimit((current) => current + 100)}>Mostrar 100 más</button>}
            </>}
          </Panel></details>}

          {error && <Panel style={{ borderColor: "#fecaca", color: "#991b1b", marginBottom: 16 }}>{error}</Panel>}
          {syncNotice && <Panel style={{ borderColor: "#fde68a", background: "#fffbeb", color: "#92400e", marginBottom: 16 }}>{syncNotice}</Panel>}
          {respondSyncProgress && <RespondSyncProgress result={respondSyncProgress} />}
          {loading && <Panel style={{ marginBottom: 16 }}>Actualizando datos...</Panel>}
          <EmptyModuleNotice data={data} liveSummary={liveSummary} />

          <Panel style={{ marginBottom: 16 }}>
            <h2 style={{ ...h2, fontSize: 21 }}>Acciones registradas en el Centro de Trabajo</h2>
            <p style={muted}>Estos conteos provienen de seguimientos y oportunidades estructurados; no incluyen automáticamente los pendientes observados en Respond.io que aparecen arriba. Un riesgo comercial no implica incumplimiento.</p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: 10, marginTop: 14 }}>
              {[
                ["gerencia", "Revisión gerencial", "Acción formal vencida y riesgo documentado"],
                ["impulso", "Impulso comercial", "Oportunidad que necesita siguiente paso"],
                ["asesor", "Seguimiento del asesor", "Atención ordinaria o evidencia por verificar"],
              ].map(([key, label, description]) => (
                <button key={key} onClick={() => setFilter(key)} style={{ ...secondaryButtonStyle, textAlign: "left", whiteSpace: "normal", padding: 12, minWidth: 0, borderColor: filter === key ? brand.red : "#e5e7eb" }}>
                  <strong style={{ display: "block", fontSize: 20, color: "#111827" }}>{!data?.dataCoverage?.opportunities && !data?.dataCoverage?.respondSnapshots && !visibleItems.length ? "Sin registro" : attentionCounts[key]}</strong>
                  <strong style={{ display: "block" }}>{label}</strong>
                  <span style={{ display: "block", fontSize: 11, lineHeight: 1.4, marginTop: 4, color: "#6b7280" }}>{description}</span>
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "14px 0" }}>
              {filters.map(([key, label]) => (
                <button key={key} onClick={() => setFilter(key)} style={filter === key ? buttonStyle : secondaryButtonStyle}>{label}</button>
              ))}
            </div>
            <WorkTable items={visibleItems} demo={isVisualDemo} canAudit={canRegisterSupervision} onAudit={openRowIntervention} onViewCita={(item) => {
              setRowInterventionMessage(null);
              setCitaDetail(item);
            }} interventions={currentInterventions} selectedItemId={selectedWorkItemId} onFollowUp={openInterventionFollowUp} />
          </Panel>

          {isManagerView && !selectedAdvisor && (
            <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: 16, marginBottom: 16 }}>
              <PeoplePriorities priorities={data?.peoplePriorities || []} onSupervise={setSelectedAdvisor} onIntervene={openIntervention} onFollowUp={openInterventionFollowUp} readOnly={isVisualDemo} />
              <OperationsAttention items={data?.operationsAttention || []} onSupervise={setSelectedAdvisor} />
            </section>
          )}

          {isManagerView && !selectedAdvisor && (
            <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: 16, marginBottom: 16 }}>
              <InterventionsTable items={currentInterventions} onStatusChange={updateInterventionStatus} highlightedId={highlightedIntervention} readOnly={isVisualDemo} isDirection={profile?.role_id === "admin"} title="Intervenciones vigentes" emptyText="No hay intervenciones gerenciales abiertas." />
              <InterventionsTable items={resolvedInterventions} onStatusChange={updateInterventionStatus} highlightedId={highlightedIntervention} readOnly={isVisualDemo} isDirection={profile?.role_id === "admin"} title="Señales resueltas · historial" emptyText="No hay señales resueltas en este periodo." />
            </section>
          )}

          {isManagerView && (
            <section style={{ marginBottom: 16 }}>
              <h2 style={{ ...h2, marginBottom: 10 }}>Indicadores generales · contexto</h2>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
                {profile?.role_id === "admin" && <Card label="Meta del equipo" value={metric(management.metaEquipo, fmtMoney)} sub="Comisión nueva mensual objetivo." />}
                {profile?.role_id === "admin" && <Card
                  label="Cerrado nuevo"
                  value={metric(management.cerradoNuevo, fmtMoney)}
                  sub={management.closureCoverage?.pendingClassification ? `${management.closureCoverage.pendingClassification} cierre(s) del periodo atribuido(s) por vendedor textual pendiente(s) de estructurar.` : "Comisión nueva cerrada con asesor estructurado."}
                  strong={!!(management.closureCoverage?.structuredNew || management.closureCoverage?.textMatchedAdvisor)}
                />}
                {profile?.role_id === "admin" && <Card label="Pipeline comisión estimada" value={!data?.dataCoverage?.opportunities ? "Sin dato verificable" : metric(management.pipeline, fmtMoney)} sub="Comisión estimada sólo en oportunidades registradas." />}
                <Card label="Citas efectivas acumuladas" value={isVisualDemo || management.citasEquipo == null || management.citasRequeridasAcumuladas == null ? "Sin dato vigente" : `${management.citasEquipo} de ${management.citasRequeridasAcumuladas}`} sub="Realizadas vs requeridas acumuladas." />
                <Card label="Clientes esperando respuesta" value={liveSummary ? liveSummary.pending : metric(management.clientesEsperandoRespuesta)} sub={liveSummary ? "Pendientes verificados en conversaciones con lectura reciente." : "Sin cobertura vigente no equivale a cero actividad."} />
              </div>
            </section>
          )}

          {isManagerView && (
            <section style={{ marginBottom: 16 }}>
              <h2 style={{ ...h2, marginBottom: 10 }}>Indicadores operativos</h2>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
                <Card label="Citas de hoy" value={isVisualDemo || management.citasHoy == null || management.citasRequeridasHoy == null ? "Sin dato vigente" : `${management.citasHoy} de ${management.citasRequeridasHoy}`} sub="Agendadas vs requeridas hoy." />
                <Card label="Conversaciones abiertas" value={liveSummary ? liveSummary.observed : metric(management.conversacionesAbiertas)} sub={liveSummary ? "Observadas en la lectura directa; no todas calificadas." : "Sin cobertura vigente no equivale a cero actividad."} />
                <Card label="Seguimientos vencidos" value={metric(management.seguimientosVencidos)} strong={!isVisualDemo && management.seguimientosVencidos > 0} />
                <Card label="Oportunidades en riesgo" value={metric(management.oportunidadesEnRiesgo)} strong={!isVisualDemo && management.oportunidadesEnRiesgo > 0} />
                <Card label="Intervenciones" value={metric(management.intervencionesPorRegistrar, (value) => `${value} por registrar`)} sub={isVisualDemo ? "Muestra ficticia; sin conexión operativa." : `${management.intervencionesActivas ?? "Sin dato"} activas/en seguimiento.`} />
              </div>
            </section>
          )}

          {!isManagerView && <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12, marginBottom: 16 }}>
            <Card label="Citas de hoy" value={summary.todayCitas || 0} />
            <Card label="Citas efectivas acumuladas" value={summary.effectiveCitas || 0} />
            <Card label="Conversaciones abiertas" value={metric(summary.openConversations)} sub="Sin cobertura vigente no equivale a cero actividad." />
            <Card label="Esperando respuesta" value={metric(summary.waitingResponses)} sub="Sin cobertura vigente no equivale a cero actividad." />
            <Card label="Seguimientos vencidos" value={summary.overdueActions || 0} strong={summary.overdueActions > 0} />
            {profile?.role_id === "admin" && <Card label="Pipeline comisión estimada" value={fmtMoney(summary.pipeline)} />}
          </section>}

          {isManagerView && (
            <Panel style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <div>
                  <h2 style={h2}>Supervisar</h2>
                  <p style={muted}>Desempeño operativo del equipo para decidir a quién intervenir hoy.</p>
                </div>
                <select value={selectedAdvisor} onChange={(e) => setSelectedAdvisor(e.target.value)} style={inputStyle}>
                  <option value="">Vista gerencial del equipo</option>
                  {(data?.advisorRows || []).map((advisor) => (
                    <option key={advisor.id} value={advisor.isUnassigned ? "__unassigned" : advisor.id}>{advisor.name} · {labelize(advisor.availability)}</option>
                  ))}
                </select>
              </div>
              {!selectedAdvisor && <AdvisorTable advisors={data?.advisorRows || []} onPick={openCartera} demo={isVisualDemo} showFinancials={profile?.role_id === "admin"} />}
              {selectedAdvisor && <p role="status" style={{ ...muted, marginTop: 12 }}>Cartera seleccionada: {selectedAdvisor === "__unassigned" ? "contactos sin asignar" : advisorById.get(selectedAdvisor)?.name || "asesor"}. Conversaciones actuales visibles arriba: {visibleLiveContacts.length}. Registros de trabajo estructurados en esta vista: {scopedConsolidatedItems.length}. {scopedConsolidatedItems.length === 0 ? "Sin oportunidades o citas estructuradas para mostrar aquí; las conversaciones siguen accesibles arriba." : ""} <button onClick={() => openCartera("")} style={secondaryButtonStyle}>Ver equipo completo</button></p>}
            </Panel>
          )}

          <Panel style={{ marginBottom: 16 }}>
            <h2 style={h2}>Desglose de señales</h2>
            <p style={muted}>Filtros operativos complementarios; no son por sí solos motivos de intervención.</p>
            <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
              {prioritySummaries.map((group) => <PriorityGroup key={group.key} group={group} onView={() => setFilter(group.filter)} />)}
              {prioritySummaries.length === 0 && <p style={muted}>Sin señales adicionales en esta vista.</p>}
            </div>
          </Panel>
        </div>
      </main>
      {interventionDraft && (
        <InterventionModal
          draft={interventionDraft}
          setDraft={setInterventionDraft}
          saving={savingIntervention}
          onClose={() => setInterventionDraft(null)}
          onSubmit={submitIntervention}
        />
      )}
      {rowInterventionDraft && (
        <RowInterventionModal
          draft={rowInterventionDraft}
          setDraft={setRowInterventionDraft}
          message={rowInterventionMessage}
          saving={savingIntervention}
          onClose={closeRowIntervention}
          onSubmit={submitRowIntervention}
        />
      )}
      {citaDetail && (
        <CitaModal item={citaDetail} onClose={() => setCitaDetail(null)} />
      )}
      {contactJournal && <ContactJournalModal draft={contactJournal} setDraft={setContactJournal}
        history={journalHistory} loading={journalLoading} saving={journalSaving} message={journalMessage}
        onSubmit={saveContactJournal} onClose={() => setContactJournal(null)} />}
    </Layout>
  );
}

function Panel({ children, style }) {
  return <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 16, padding: 18, boxShadow: "0 1px 3px rgba(17,24,39,.05)", ...style }}>{children}</div>;
}

const h2 = { margin: 0, color: "#111827", fontSize: 18, fontWeight: 950 };
const muted = { margin: "5px 0 0", color: "#6b7280", fontSize: 12, lineHeight: 1.45 };

function PriorityGroup({ group, onView }) {
  const label = group.count === 1 ? group.singular : group.label;
  return (
    <div style={{ border: `1px solid ${tone[group.variant]?.border || "#e5e7eb"}`, borderRadius: 12, padding: 12, background: tone[group.variant]?.bg || "#fcfcfd", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ width: 10, height: 10, borderRadius: 999, background: tone[group.variant]?.color || "#6b7280", flex: "0 0 auto" }} />
        <strong style={{ color: "#111827", fontSize: 14 }}>{group.count} {label}</strong>
      </div>
      <button onClick={onView} style={secondaryButtonStyle}>Ver</button>
    </div>
  );
}

function AdvisorTable({ advisors, onPick, demo = false, showFinancials = false }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 270px), 1fr))", gap: 10, marginTop: 14 }}>
      {advisors.map((row) => (
        <div key={row.id} style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 12, minWidth: 0, overflowWrap: "anywhere" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}><div><strong>{row.name}</strong><div style={muted}>{row.email}</div></div><Badge variant={row.capacityWeight > 0 ? "bajo" : "alta"}>{labelize(row.availability)}</Badge></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10, marginTop: 12 }}>
            <WorkDetail label="Citas KPI" value={demo ? "No conectado" : row.citasEffective == null || row.citasRequired == null ? "Sin dato vigente" : `${row.citasEffective}/${row.citasRequired}`} />
            <WorkDetail label="Cumplimiento" value={demo ? "No conectado" : row.kpiCitasPct == null ? "No evaluable" : fmtPct(row.kpiCitasPct)} />
            <WorkDetail label="Esperando" value={demo ? "No conectado" : row.summary.waitingResponses ?? "Sin dato vigente"} />
            <WorkDetail label="Vencidos" value={demo ? "No conectado" : row.summary.overdueActions ?? "Sin dato vigente"} />
            <WorkDetail label="Riesgo" value={demo ? "No conectado" : row.summary.riskOpportunities ?? "Sin dato vigente"} />
            {showFinancials && <WorkDetail label="Pipeline" value={demo ? "No conectado" : row.summary.pipeline == null ? "Sin dato vigente" : fmtMoney(row.summary.pipeline)} />}
          </div>
          <button onClick={() => onPick(row.isUnassigned ? "__unassigned" : row.id)} style={{ ...secondaryButtonStyle, marginTop: 12 }}>Ver cartera</button>
        </div>
      ))}
    </div>
  );
}

function PeoplePriorities({ priorities, onSupervise, onIntervene, onFollowUp, readOnly = false }) {
  return (
    <Panel>
      <h2 style={h2}>Quién requiere mi atención</h2>
      <p style={muted}>Solo casos con evidencia para revisión de Guillermo. Otros pendientes siguen en la lista comercial.</p>
      <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
        {priorities.length === 0 && <p style={muted}>No hay evidencia suficiente para una intervención gerencial en la cobertura disponible; esto no significa cero actividad.</p>}
        {priorities.map((item) => (
          <div key={item.advisorId} style={{ border: `1px solid ${tone[item.variant]?.border || "#e5e7eb"}`, background: tone[item.variant]?.bg || "#fff", borderRadius: 12, padding: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
              <div>
                <strong style={{ color: "#111827", fontSize: 15 }}>{item.advisorName}</strong>
                <p style={{ ...muted, marginTop: 6 }}>{item.why.join(" + ")}</p>
                <p style={{ margin: "8px 0 0", color: "#374151", fontSize: 13 }}>Acción recomendada: <strong>{item.recommendedAction}</strong></p>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button onClick={() => onSupervise(item.advisorId)} style={secondaryButtonStyle}>Supervisar</button>
                {!readOnly && (item.activeIntervention?.id ? (
                  <button onClick={() => onFollowUp(item.activeIntervention.id)} style={buttonStyle}>Ver seguimiento</button>
                ) : (
                  <button onClick={() => onIntervene(item)} style={buttonStyle}>Registrar intervención</button>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function OperationsAttention({ items, onSupervise }) {
  return (
    <Panel>
      <h2 style={h2}>Operaciones que requieren atención</h2>
      <p style={muted}>Oportunidades con evidencia comercial; un riesgo no demuestra incumplimiento del asesor.</p>
      <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
        {items.length === 0 && <p style={muted}>No hay operaciones calificadas para esta sección en la cobertura disponible. Los pendientes de conversación permanecen en la lista de trabajo.</p>}
        {items.map((item) => (
          <div key={item.id} style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 12 }}>
            <div style={{ display: "flex", gap: 8, justifyContent: "space-between", flexWrap: "wrap" }}><strong style={{ color: "#111827" }}>{item.client}</strong><Badge variant={item.attention?.kind === "gerencia" ? "alta" : "normal"}>{item.attention?.label || "Impulso comercial"}</Badge></div>
            <p style={muted}>{item.property || item.stage} · {item.advisorName}</p>
            {item.commercialService && <p style={muted}>Servicio: {labelize(item.commercialService)}</p>}
            <p style={{ margin: "8px 0", color: "#374151", fontSize: 13 }}>{item.reason}</p>
            {item.nextAction && <p style={{ margin: "8px 0", color: "#374151", fontSize: 13 }}>Siguiente acción: <strong>{item.nextAction}</strong></p>}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button onClick={() => onSupervise(item.advisorId)} style={secondaryButtonStyle}>Supervisar</button>
              {item.respondDeepLink && <a href={item.respondDeepLink} target="_blank" rel="noreferrer" style={{ ...secondaryButtonStyle, textDecoration: "none" }}>Abrir conversación</a>}
              {item.respondContactId && !item.respondDeepLink && <span style={{ color: "#6b7280", fontSize: 12, fontWeight: 900 }}>Sin enlace Respond.io configurado</span>}
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function InterventionsTable({ items, onStatusChange, highlightedId, readOnly = false, isDirection = false, title = "Seguimiento de intervenciones", emptyText = "Aún no hay intervenciones registradas." }) {
  const todayKey = new Date().toISOString().slice(0, 10);
  const ordered = (items || []).slice().sort((a, b) => {
    const aDue = a.review_on && a.review_on <= todayKey ? 0 : 1;
    const bDue = b.review_on && b.review_on <= todayKey ? 0 : 1;
    return aDue - bDue || String(a.review_on || "9999-12-31").localeCompare(String(b.review_on || "9999-12-31"));
  });
  const reviewIntervention = (item) => {
    const notes = window.prompt("Nota breve de revisión (opcional):", "") || "";
    onStatusChange(item.id, item.status, notes);
  };
  return (
    <Panel>
      <h2 style={h2}>{title}</h2>
      <p style={muted}>Intervenciones registradas, revisiones próximas y cambios de estado.</p>
      <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
        {ordered.length === 0 && <p style={muted}>{emptyText}</p>}
        {ordered.slice(0, 8).map((item) => {
          const signal = item.signalState ? interventionSignalLabels[item.signalState.state] || interventionSignalLabels.undetermined : null;
          return (
            <div id={`intervention-${item.id}`} key={item.id} style={{ border: `1px solid ${highlightedId === item.id ? brand.red : "#e5e7eb"}`, borderRadius: 12, padding: 12, boxShadow: highlightedId === item.id ? "0 0 0 3px rgba(194,18,47,.10)" : "none" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <strong style={{ color: "#111827" }}>{item.advisor?.full_name || item.advisor?.email || "Asesor"}</strong>
                  <p style={muted}>{item.reason}</p>
                </div>
                {item.review_on && <Badge variant={item.review_on <= todayKey && ACTIVE_INTERVENTION_STATUSES.has(item.status) ? "critica" : "normal"}>{item.review_on <= todayKey ? "Para revisar" : "Próxima revisión"}</Badge>}
              </div>
              <p style={{ margin: "8px 0", color: "#374151", fontSize: 13 }}>Acción: <strong>{displayAction(item.agreed_action, item)}</strong>{item.review_on ? ` · Revisión ${formatReviewDate(item.review_on)}` : ""}</p>
              {signal && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
                  <Badge variant={signal.variant}>{signal.label}</Badge>
                  <span style={{ color: "#6b7280", fontSize: 12 }}>{item.signalState.reason}</span>
                </div>
              )}
              <InterventionComparison item={item} />
              <InterventionTimeline events={item.events || []} />
              {!readOnly && (isDirection || item.status !== "cerrada_decision_tomada") && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
                <select value={item.status} onChange={(e) => onStatusChange(item.id, e.target.value)} style={{ ...inputStyle, maxWidth: 260 }}>
                  {Object.entries(interventionStatusLabels).filter(([value]) => isDirection || value !== "cerrada_decision_tomada").map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <button onClick={() => reviewIntervention(item)} style={secondaryButtonStyle}>Registrar revisión</button>
              </div>}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function InterventionComparison({ item }) {
  const latest = (item.events || []).find((event) => event.comparison && Object.keys(event.comparison).length);
  const initial = item.indicators?.initialSnapshot || item.indicators?.uiSnapshot || null;
  const metrics = latest?.comparison
    ? [
      ["Clientes esperando respuesta", latest.comparison.waitingResponses],
      ["Citas efectivas", latest.comparison.effectiveCitas],
      ["Conversaciones abiertas", latest.comparison.openConversations],
    ]
    : initial
      ? [
        ["Clientes esperando respuesta", { after: initial.waitingResponses }],
        ["Citas efectivas", { after: initial.effectiveCitas }],
        ["Conversaciones abiertas", { after: initial.openConversations }],
      ]
      : [];
  if (!metrics.length) return null;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 6, marginTop: 10 }}>
      {metrics.map(([label, metric]) => (
        <div key={label} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 8, background: "#f9fafb" }}>
          <div style={{ color: "#6b7280", fontSize: 10, fontWeight: 900, textTransform: "uppercase" }}>{label}</div>
          <div style={{ color: "#111827", fontWeight: 950, marginTop: 2 }}>
            {metric?.before !== undefined ? `${metric.before} → ${metric.after}` : metric?.after ?? "—"}
          </div>
        </div>
      ))}
    </div>
  );
}

function InterventionTimeline({ events }) {
  if (!events?.length) return null;
  return (
    <div style={{ marginTop: 10, borderTop: "1px solid #f3f4f6", paddingTop: 8 }}>
      <div style={{ color: "#6b7280", fontSize: 11, fontWeight: 900, textTransform: "uppercase" }}>Historial</div>
      <div style={{ display: "grid", gap: 5, marginTop: 6 }}>
        {events.slice(0, 4).map((event) => (
          <div key={event.id} style={{ color: "#374151", fontSize: 12 }}>
            <strong>{labelize(event.event_type)}</strong>
            {event.new_status ? ` · ${labelize(event.new_status)}` : ""}
            {" · "}{formatDateTime(event.created_at)}
            {event.notes ? <div style={{ color: "#6b7280", marginTop: 2 }}>{event.notes}</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function ContactJournalModal({ draft, setDraft, history, loading, saving, message, onSubmit, onClose }) {
  const set = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const contact = draft.contact;
  const author = (id) => history?.authors?.[id] || "Autor no disponible";
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(17,24,39,.5)", display: "grid", placeItems: "center", zIndex: 2200, padding: 16 }}>
      <div role="dialog" aria-modal="true" aria-label="Registro de conversación comercial" style={{ width: "min(720px, 100%)", maxHeight: "calc(100vh - 32px)", overflowY: "auto", background: "#fff", borderRadius: 16, padding: 20 }}>
        <h2 style={{ ...h2, fontSize: 20 }}>Registro de conversación comercial</h2>
        <p style={muted}>{contact.contactName || `Contacto ${contact.contactId}`} · Contact ID {contact.contactId} · {contact.assigneeName || "Sin asesor verificado"}</p>
        <p style={{ ...muted, marginTop: 8 }}>Este registro es interno de InmoAdmin. No envía mensajes ni modifica la conversación en Respond.io. {draft.readOnly ? "La conversación no está abierta dentro del alcance comercial vigente: historial de solo lectura." : ""}</p>
        {!draft.readOnly && <><div style={{ display: "flex", gap: 8, margin: "16px 0", flexWrap: "wrap" }}>
          <button type="button" onClick={() => set("kind", "note")} style={draft.kind === "note" ? buttonStyle : secondaryButtonStyle}>Nota ordinaria</button>
          {contact.canIntervene && <button type="button" onClick={() => set("kind", "intervention")} style={draft.kind === "intervention" ? buttonStyle : secondaryButtonStyle}>Intervención formal</button>}
        </div>
        <p style={muted}>{draft.kind === "note" ? "Documenta la observación sin abrir una intervención gerencial." : "Úsala sólo cuando acuerdes una acción gerencial concreta con un asesor verificado."}</p>
        <label style={labelStyle}>Qué observaste</label>
        <textarea value={draft.observation} onChange={(event) => set("observation", event.target.value)} maxLength={draft.kind === "intervention" ? 500 : 1000} rows={3} style={{ ...inputStyle, resize: "vertical" }} />
        <label style={labelStyle}>Acción acordada con el asesor {draft.kind === "intervention" ? "(obligatoria)" : "(opcional)"}</label>
        <input value={draft.agreedAction} onChange={(event) => set("agreedAction", event.target.value)} maxLength={draft.kind === "intervention" ? 220 : 500} style={inputStyle} />
        <label style={labelStyle}>Fecha de seguimiento (opcional)</label>
        <input type="date" value={draft.reviewOn} onChange={(event) => set("reviewOn", event.target.value)} style={inputStyle} /></>}
        {message && <p role="status" style={{ color: message.type === "error" ? "#991b1b" : "#047857", fontWeight: 800 }}>{message.text}</p>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button type="button" onClick={onClose} disabled={saving} style={secondaryButtonStyle}>Cerrar</button>
          {!draft.readOnly && <button type="button" onClick={onSubmit} disabled={saving || !draft.observation.trim() || (draft.kind === "intervention" && !draft.agreedAction.trim())} style={buttonStyle}>{saving ? "Guardando..." : draft.kind === "note" ? "Guardar nota" : "Registrar intervención"}</button>}
        </div>
        <div style={{ borderTop: "1px solid #e5e7eb", marginTop: 20, paddingTop: 16 }}>
          <h3 style={{ ...h2, fontSize: 16 }}>Historial de este contacto</h3>
          {loading && <p style={muted}>Cargando historial...</p>}
          {!loading && history && !history.notes.length && !history.interventions.length && <p style={muted}>Aún no hay notas ni intervenciones registradas para este Contact ID.</p>}
          {(history?.notes || []).map((note) => <div key={note.id} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 10, marginTop: 10 }}>
            <strong>Nota ordinaria</strong> · {author(note.actor_profile_id)} · {formatDateTime(note.created_at)}
            <div style={{ ...muted, marginTop: 6 }}>{note.observation}</div>
            {note.agreed_action && <div style={muted}>Acción acordada: {note.agreed_action}</div>}
            {note.review_on && <div style={muted}>Seguimiento: {note.review_on}</div>}
          </div>)}
          {(history?.interventions || []).map((intervention) => <div key={intervention.id} style={{ border: "1px solid #fecaca", borderRadius: 10, padding: 10, marginTop: 10 }}>
            <strong>Intervención formal · {labelize(intervention.status)}</strong> · {author(intervention.actor_profile_id)} · {formatDateTime(intervention.created_at)}
            <div style={{ ...muted, marginTop: 6 }}>Observación: {intervention.reason}</div>
            {intervention.notes && intervention.notes !== intervention.reason && <div style={muted}>Contexto completo: {intervention.notes}</div>}
            <div style={muted}>Acción acordada: {intervention.agreed_action}</div>
            {intervention.review_on && <div style={muted}>Seguimiento: {intervention.review_on}</div>}
            <InterventionTimeline events={(history?.events || []).filter((event) => event.intervention_id === intervention.id)} />
          </div>)}
        </div>
      </div>
    </div>
  );
}

function InterventionModal({ draft, setDraft, saving, onClose, onSubmit }) {
  const set = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(17,24,39,.45)", display: "grid", placeItems: "center", zIndex: 2000, padding: 16 }}>
      <div style={{ width: "min(520px, 100%)", background: "#fff", borderRadius: 16, border: "1px solid #e5e7eb", padding: 20, boxShadow: "0 24px 80px rgba(17,24,39,.22)" }}>
        <h2 style={{ ...h2, fontSize: 20 }}>Registrar intervención</h2>
        <p style={{ ...muted, marginBottom: 14 }}>{draft.advisorName}</p>
        <InterventionDraftSnapshot snapshot={draft.advisorSnapshot} />
        <label style={labelStyle}>Motivo</label>
        <input value={draft.reason} onChange={(e) => set("reason", e.target.value)} style={inputStyle} />
        <label style={labelStyle}>Acción acordada</label>
        <input value={draft.agreedAction} onChange={(e) => set("agreedAction", e.target.value)} style={inputStyle} />
        <label style={labelStyle}>Fecha de revisión</label>
        <input type="date" value={draft.reviewOn} onChange={(e) => set("reviewOn", e.target.value)} style={inputStyle} />
        <label style={labelStyle}>Nota breve opcional</label>
        <textarea value={draft.notes} onChange={(e) => set("notes", e.target.value)} rows={3} style={{ ...inputStyle, resize: "vertical" }} />
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button onClick={onClose} style={secondaryButtonStyle}>Cancelar</button>
          <button onClick={onSubmit} disabled={saving} style={buttonStyle}>{saving ? "Guardando..." : "Registrar"}</button>
        </div>
      </div>
    </div>
  );
}

function InterventionDraftSnapshot({ snapshot }) {
  if (!snapshot) return (
    <div style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 10, background: "#f9fafb", marginBottom: 12 }}>
      <p style={{ margin: 0, color: "#6b7280", fontSize: 12, fontWeight: 800 }}>El sistema capturará automáticamente los indicadores actuales al guardar.</p>
    </div>
  );
  const metrics = [
    ["Clientes esperando", snapshot.waitingResponses],
    ["Citas efectivas", `${snapshot.effectiveCitas || 0}/${snapshot.citasRequired || 0}`],
    ["KPI citas", snapshot.kpiCitasPct === null || snapshot.kpiCitasPct === undefined ? "No evaluable" : fmtPct(snapshot.kpiCitasPct)],
    ["Conversaciones abiertas", snapshot.openConversations],
  ];
  return (
    <div style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 10, background: "#f9fafb", marginBottom: 12 }}>
      <p style={{ margin: "0 0 8px", color: "#6b7280", fontSize: 11, fontWeight: 900, textTransform: "uppercase" }}>Indicadores automáticos</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 6 }}>
        {metrics.map(([label, value]) => <Detail key={label} label={label} value={value} />)}
      </div>
    </div>
  );
}

function RowInterventionModal({ draft, setDraft, message, saving, onClose, onSubmit }) {
  const item = draft.item;
  const set = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(17,24,39,.45)", display: "grid", placeItems: "center", zIndex: 2100, padding: 16 }}>
      <div style={{ width: "min(680px, 100%)", maxHeight: "calc(100vh - 32px)", overflowY: "auto", background: "#fff", borderRadius: 16, border: "1px solid #e5e7eb", padding: 20, boxShadow: "0 24px 80px rgba(17,24,39,.22)" }}>
        <h2 style={{ ...h2, fontSize: 20 }}>Intervenir operación</h2>
        <p style={{ ...muted, marginBottom: 14 }}>Revisión ligada a una fila específica de la lista de trabajo.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10, marginBottom: 14 }}>
          <Detail label="Cliente" value={cleanContactName(item.client)} />
          <Detail label="Propiedad" value={item.property || "Sin propiedad vinculada"} />
          <Detail label="Asesor" value={draft.advisorName} />
          <Detail label="Etapa" value={labelize(item.stage)} />
          <Detail label="Riesgo" value={labelize(item.risk || "normal")} />
          <Detail label="Próxima acción registrada" value={displayAction(item.nextAction, item)} />
        </div>
        <Detail label="Señales" value={compactSignals(item).join(" · ") || "Sin señales adicionales"} />
        <label style={labelStyle}>Acción gerencial recomendada</label>
        <input value={draft.agreedAction} onChange={(e) => set("agreedAction", e.target.value)} style={inputStyle} />
        <label style={labelStyle}>Fecha de revisión</label>
        <input type="date" value={draft.reviewOn} onChange={(e) => set("reviewOn", e.target.value)} style={inputStyle} />
        <label style={labelStyle}>Nota para la intervención</label>
        <textarea id="row-intervention-note" value={draft.notes} onChange={(e) => set("notes", e.target.value)} rows={4} placeholder="Opcional: acuerdo, instrucción o contexto para seguimiento." style={{ ...inputStyle, resize: "vertical" }} />
        {message && <p style={{ margin: "10px 0 0", color: message.type === "error" ? "#991b1b" : "#047857", fontSize: 13, fontWeight: 800 }}>{message.text}</p>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
          <button onClick={onClose} disabled={saving} style={secondaryButtonStyle}>Cancelar</button>
          <button onClick={onSubmit} disabled={saving} style={buttonStyle}>{saving ? "Registrando..." : "Registrar intervención"}</button>
        </div>
      </div>
    </div>
  );
}

function CitaModal({ item, onClose }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(17,24,39,.45)", display: "grid", placeItems: "center", zIndex: 2100, padding: 16 }}>
      <div style={{ width: "min(620px, 100%)", background: "#fff", borderRadius: 16, border: "1px solid #e5e7eb", padding: 20, boxShadow: "0 24px 80px rgba(17,24,39,.22)" }}>
        <h2 style={{ ...h2, fontSize: 20 }}>Detalle de cita</h2>
        <p style={{ ...muted, marginBottom: 14 }}>Cita vinculada por ID estable: {item.citaId}</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
          <Detail label="Cliente" value={cleanContactName(item.client)} />
          <Detail label="Propiedad" value={item.property || "Sin propiedad vinculada"} />
          <Detail label="Asesor" value={item.ownerName || "Sin asignar"} />
          <Detail label="Fecha y hora" value={formatDateTime(item.dueAt)} />
          <Detail label="Estado de cita" value={labelize(item.citaEstado || item.stage)} />
          <Detail label="Confirmación" value={labelize(item.citaConfirmacionEstado || item.confirmationStatus)} />
          <Detail label="Próxima acción" value={displayAction(item.nextAction, item)} />
        </div>
        <div style={{ marginTop: 12 }}>
          <Detail label="Notas" value={item.citaNotas || "Sin notas registradas"} />
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
          <button onClick={onClose} style={buttonStyle}>Volver a Mi Gerencia</button>
        </div>
      </div>
    </div>
  );
}

function RespondSyncProgress({ result }) {
  const batch = result?.batch || {};
  const metrics = [
    ["estado", result?.status],
    ["lote", result?.batchNumber],
    ["contactos procesados", result?.contactsProcessed],
    ["snapshotsUpserted", result?.snapshotsUpserted],
    ["snapshots creados", result?.snapshotsCreated],
    ["snapshots actualizados", result?.snapshotsUpdated],
    ["ignorados fuera de ventas", result?.contactsIgnoredOutsideSales],
    ["conflictos de area", result?.contactsExcludedAreaConflict],
    ["requests mensajes", result?.messageRequests],
    ["ultimo lote contactos", batch.contactsProcessed],
    ["ultimo lote snapshots", batch.snapshotsUpserted],
    ["motivo", result?.stoppedReason || "en_proceso"],
  ];
  return (
    <Panel style={{ borderColor: "#bfdbfe", background: "#eff6ff", marginBottom: 16 }}>
      <h2 style={h2}>Sincronización Respond.io</h2>
      <p style={{ ...muted, marginTop: 6 }}>Proceso definitivo por lotes de 50 contactos. Solo se almacenan metadatos autorizados.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8, marginTop: 12 }}>
        {metrics.map(([label, value]) => <SyncMetric key={label} label={label} value={value} />)}
      </div>
      {result?.lastError && <p style={{ margin: "10px 0 0", color: "#991b1b", fontWeight: 900 }}>{result.lastError}</p>}
    </Panel>
  );
}

function SyncMetric({ label, value }) {
  return (
    <div style={{ border: "1px solid #dbeafe", borderRadius: 10, padding: "8px 10px", background: "#fff" }}>
      <div style={{ color: "#6b7280", fontSize: 11, fontWeight: 900 }}>{label}</div>
      <div style={{ color: "#111827", fontSize: 15, fontWeight: 950, marginTop: 2 }}>{value ?? "—"}</div>
    </div>
  );
}

function Detail({ label, value }) {
  return (
    <div style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 10, background: "#f9fafb" }}>
      <p style={{ margin: 0, color: "#6b7280", fontSize: 11, fontWeight: 900, textTransform: "uppercase", letterSpacing: 0.35 }}>{label}</p>
      <p style={{ margin: "5px 0 0", color: "#111827", fontSize: 13, fontWeight: 800, lineHeight: 1.35 }}>{value || "n/d"}</p>
    </div>
  );
}

function actionForItem(item, canAudit) {
  if (item.types?.includes("cita")) {
    if (item.citaId) return { label: "Ver cita", kind: "cita" };
    return { label: "Cita no vinculada", kind: "info", title: "No existe un registro de cita vinculado a esta actividad." };
  }
  if (item.types?.includes("oportunidad")) return { label: "Actualizar", kind: "pending" };
  return null;
}

function compactSignals(item) {
  const labels = unique(item.signals || item.types || []).map((signal) => signalLabels[signal] || labelize(signal));
  if (item.confirmationStatus && item.types?.includes("cita")) labels.push(labelize(item.confirmationStatus));
  return unique(labels);
}

function ChannelSignals({ item }) {
  const signals = compactSignals(item);
  const visible = signals.slice(0, 3);
  const remaining = signals.length - visible.length;
  const channel = String(item.channel || "n/d")
    .split("+")
    .map((part) => labelize(part.trim()))
    .join(" + ");
  return (
    <div>
      <div style={{ color: "#374151", fontWeight: 800 }}>{channel}{item.conversationStatus ? ` · ${labelize(item.conversationStatus)}` : ""}</div>
      {signals.length > 0 && (
        <div title={signals.join(" · ")} style={{ marginTop: 5, color: "#6b7280", fontSize: 12, lineHeight: 1.35 }}>
          {visible.join(" · ")}{remaining > 0 ? ` · +${remaining}` : ""}
        </div>
      )}
    </div>
  );
}

function WorkTable({ items, onAudit, onViewCita, onFollowUp, interventions = [], selectedItemId = null, canAudit = false, demo = false }) {
  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
      {items.length === 0 ? <p style={muted}>Sin elementos para este filtro en la cobertura disponible.</p> : items.map((item) => {
            const action = actionForItem(item, canAudit);
            const activeIntervention = findActiveInterventionForItem(item, interventions);
            const canInterveneItem = canAudit && item.ownerId;
            const attention = item.attention || classifyCommercialAttention(item);
            return (
              <article key={item.id} style={{ border: `1px solid ${selectedItemId === item.id ? brand.red : "#e5e7eb"}`, borderRadius: 12, padding: 14, minWidth: 0, overflowWrap: "anywhere" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div><strong>{cleanContactName(item.client)}</strong><p style={muted}>{item.property || "Propiedad no especificada"}{item.commercialService ? ` · ${labelize(item.commercialService)}` : ""}</p></div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}><Badge variant={attention.kind === "gerencia" ? "alta" : "normal"}>{attention.label}</Badge><Badge variant={item.risk === "critico" ? "critica" : item.risk === "alto" ? "alta" : "normal"}>Riesgo {labelize(item.risk || "normal")}</Badge></div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12, marginTop: 12, minWidth: 0 }}>
                  <WorkDetail label="Asesor" value={item.ownerId ? item.ownerName : "Sin asignar · solo Dirección"} />
                  <WorkDetail label="Situación" value={`${labelize(item.stage)}${item.recoveryStatus ? ` · ${labelize(item.recoveryStatus)}` : ""}`} />
                  <WorkDetail label="Evidencia" value={item.reason} />
                  <WorkDetail label="Siguiente acción" value={displayAction(item.nextAction, item)} />
                  <WorkDetail label="Intervención" value={attention.explanation} />
                  <WorkDetail label="Fecha de referencia" value={formatDateTime(item.dueAt)} />
                </div>
                <div style={{ marginTop: 12 }}><ChannelSignals item={item} /></div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
                    {item.respondDeepLink && <a href={item.respondDeepLink} target="_blank" rel="noreferrer" style={{ ...secondaryButtonStyle, display: "inline-block", textDecoration: "none" }}>Abrir conversación</a>}
                    {item.respondContactId && !item.respondDeepLink && <span style={{ color: "#6b7280", fontSize: 12, fontWeight: 900 }}>Sin enlace Respond.io configurado</span>}
                    {!demo && !item.citaId && item.opportunityId && item.clientId && item.respondContactId && (
                      <a href={`/clientes/${encodeURIComponent(item.clientId)}?citaOrigen=${encodeURIComponent(item.opportunityId)}`}
                        style={{ ...secondaryButtonStyle, textDecoration: "none" }}>Agendar cita</a>
                    )}
                    {!demo && action?.kind === "cita" && <button onClick={() => onViewCita(item)} style={secondaryButtonStyle}>{action.label}</button>}
                    {action?.kind === "info" && <span title={action.title} style={{ color: "#6b7280", fontSize: 12, fontWeight: 900 }}>{action.label}</span>}
                    {!demo && activeIntervention?.id ? (
                      <button onClick={() => onFollowUp(activeIntervention.id)} style={secondaryButtonStyle}>Ver seguimiento</button>
                    ) : !demo && canInterveneItem ? (
                      <button onClick={() => onAudit(item)} style={secondaryButtonStyle}>Intervenir</button>
                    ) : null}
                    {action?.kind === "pending" && !activeIntervention?.id && !canInterveneItem && <span style={{ color: "#6b7280", fontSize: 12, fontWeight: 900 }}>Actualización pendiente</span>}
                </div>
              </article>
            );
          })}
    </div>
  );
}

function WorkDetail({ label, value }) {
  return <div style={{ minWidth: 0, overflowWrap: "anywhere" }}><span style={{ color: "#6b7280", fontSize: 11, fontWeight: 800 }}>{label}</span><div style={{ color: "#374151", fontSize: 13, lineHeight: 1.45 }}>{value || "No especificado"}</div></div>;
}

const th = { textAlign: "left", padding: "10px 8px", borderBottom: "1px solid #e5e7eb", color: "#6b7280", fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4 };
const td = { padding: "11px 8px", borderBottom: "1px solid #f3f4f6", color: "#374151", verticalAlign: "top" };
const labelStyle = { display: "block", margin: "12px 0 5px", color: "#374151", fontSize: 12, fontWeight: 900 };

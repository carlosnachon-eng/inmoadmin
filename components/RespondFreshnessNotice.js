import { RESPOND_FROZEN_NOTICE } from "../lib/respondDegradedMode.js";

export default function RespondFreshnessNotice({ lastUpdatedAt, realtime = false, livePanelActive = false }) {
  const date = lastUpdatedAt && Number.isFinite(Date.parse(lastUpdatedAt))
    ? new Intl.DateTimeFormat("es-MX", { dateStyle: "short", timeStyle: "short", timeZone: "America/Mexico_City" }).format(new Date(lastUpdatedAt))
    : "No disponible";
  return <aside role="status" style={{ padding: 14, margin: "12px 0", border: "1px solid #fcd34d", borderRadius: 10, background: "#fffbeb", color: "#78350f" }}>
    <strong>{realtime ? "Lectura incremental DEV — cobertura limitada" : livePanelActive ? "Indicadores históricos de Respond.io · no son la lectura comercial actual" : RESPOND_FROZEN_NOTICE}</strong>
    <div>Última actualización disponible: {date} (México).</div>
    <div>{realtime ? "Se muestran sólo snapshots recientes del piloto. Verifica cada conversación antes de actuar; la automatización comercial continúa pausada." : livePanelActive ? "Los indicadores generales de conversaciones pertenecen al histórico. El panel de Ventas y Rentas de abajo usa lecturas directas fechadas; la automatización comercial antigua continúa pausada y su backlog se conserva." : "Responsable, etapa, conversaciones abiertas y sin respuesta son históricos, no estado actual. Consulta la Inbox de Respond para operar. Automatización comercial de Inmoadmin pausada; backlog conservado."}</div>
  </aside>;
}

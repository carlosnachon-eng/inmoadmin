import { isManagerCommercialSnapshot } from "./managerCommercialView.mjs";
import { LIVE_MODE } from "./respondCommercialLive.mjs";

export function validContactId(value) {
  return typeof value === "string" && /^[0-9]{1,20}$/.test(value);
}

export function eligibleCommercialContact(snapshot) {
  return Boolean(snapshot
    && snapshot.metadata?.sync_mode === LIVE_MODE
    && snapshot.respond_conversation_status === "open"
    && snapshot.respond_record_active === true
    && snapshot.respond_blocked === false
    && isManagerCommercialSnapshot(snapshot));
}

// Reading a prior sales conversation is not the same as acting on it. Keep
// its journal available after closure, while POST still requires an open,
// active contact under eligibleCommercialContact.
export function readableCommercialHistory(snapshot) {
  return Boolean(snapshot
    && snapshot.metadata?.sync_mode === LIVE_MODE
    && isManagerCommercialSnapshot(snapshot));
}

export function currentRespondContactMatches(snapshot, current) {
  if (!snapshot || !current || String(current.id || "") !== snapshot.respond_contact_id
    || String(current.status || "").trim().toLowerCase() !== "open"
    || current.blocked === true || current.isBlocked === true
    || current.blocked_at || current.blockedAt) return false;
  const fold = (value) => String(value || "").trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const field = (slug) => (Array.isArray(current.custom_fields) ? current.custom_fields : [])
    .find((item) => fold(item.slug || item.name || item.fieldId) === slug)?.value;
  const area = fold(field("atn_area"));
  const service = fold(field("atn_servicio"));
  if ((area && area !== "ventas") || /administr|condomin|inmoadmin/.test(service)) return false;
  const assignee = current.assignee;
  const currentAssigneeId = assignee && !assignee.deleted && !assignee.isDeleted
    && !assignee.deletedAt && !assignee.deleted_at ? String(assignee.id || "") : "";
  return currentAssigneeId === String(snapshot.respond_assignee_id || "");
}

export function parseJournalInput(body) {
  const kind = body?.kind;
  if (kind !== "note" && kind !== "intervention") return { error: "Tipo de registro inválido." };
  const observation = String(body?.observation || "").trim();
  const agreedAction = String(body?.agreedAction || "").trim();
  const reviewOn = body?.reviewOn || null;
  const observationLimit = kind === "intervention" ? 500 : 1000;
  const actionLimit = kind === "intervention" ? 220 : 500;
  if (!observation || observation.length > observationLimit) return { error: `Describe lo observado (máximo ${observationLimit} caracteres).` };
  if (agreedAction.length > actionLimit || (kind === "intervention" && !agreedAction)) {
    return { error: `La intervención requiere una acción acordada de hasta ${actionLimit} caracteres.` };
  }
  if (reviewOn && (!/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(reviewOn)
    || new Date(`${reviewOn}T00:00:00Z`).toISOString().slice(0, 10) !== reviewOn)) {
    return { error: "Fecha de seguimiento inválida." };
  }
  return { kind, observation, agreedAction, reviewOn };
}

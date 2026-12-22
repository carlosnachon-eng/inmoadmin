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

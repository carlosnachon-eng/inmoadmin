import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { classifyRecoverySnapshot } from "../lib/ejecutivo/commercialRecoveryGuard.mjs";

const workCenterSource = readFileSync(new URL("../lib/ejecutivo/workCenter.js", import.meta.url), "utf8")
  .replace('import { createClient } from "@supabase/supabase-js";', 'const createClient = () => { throw Error("No database in functional fixture"); };');
const workCenter = await import(`data:text/javascript;base64,${Buffer.from(workCenterSource).toString("base64")}`);
globalThis.__recoveryFunctionalWorkCenter = {
  resolveRespondProfile: workCenter.resolveRespondProfile,
  toIsoFromRespondTimestamp: workCenter.toIsoFromRespondTimestamp,
};
const respondSource = readFileSync(new URL("../lib/ejecutivo/respondSync.js", import.meta.url), "utf8")
  .replace(/import \{[\s\S]*?\} from "\.\/workCenter";/, 'const { resolveRespondProfile, toIsoFromRespondTimestamp } = globalThis.__recoveryFunctionalWorkCenter;');
const { buildRespondSnapshot } = await import(`data:text/javascript;base64,${Buffer.from(respondSource).toString("base64")}`);
delete globalThis.__recoveryFunctionalWorkCenter;

const viewSource = readFileSync(new URL("../components/ejecutivo/WorkCenterView.js", import.meta.url), "utf8");
const start = viewSource.indexOf("function consolidateWorkItems(items) {");
const end = viewSource.indexOf("function priorityGroups(items) {", start);
assert.ok(start >= 0 && end > start);
const consolidateWorkItems = runInNewContext(`(${viewSource.slice(start, end).trim()})`, {
  Map, Set,
  unique: (values) => [...new Set((values || []).filter(Boolean))],
  cleanContactName: (value) => String(value || "Contacto sin nombre"),
  severityRank: { critica: 0, alta: 1, normal: 2, bajo: 3 },
  relevanceStage: {},
});

const now = Date.now();
const iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
const notBefore = iso(60);
const contactId = "qa-recovery-functional-1";
const profiles = [
  { id: "qa-advisor-a", email: "advisor-a@example.invalid", full_name: "Asesor QA A", role_id: "asesor", active: true },
  { id: "qa-advisor-b", email: "advisor-b@example.invalid", full_name: "Asesor QA B", role_id: "asesor", active: true },
];
const contact = (advisor, status = "open") => ({
  id: contactId, name: "Contacto QA", status, lifecycle: "lead", blocked: false,
  assignee: { id: `respond-${advisor.id}`, email: advisor.email },
  custom_fields: [{ slug: "atn_area", value: "ventas" }],
});
const incoming = { messageId: "qa-incoming-1", traffic: "incoming", timestamp: iso(3), sender: { source: "contact" } };
const humanReply = { messageId: "qa-human-1", traffic: "outgoing", timestamp: iso(2), sender: { source: "user" } };
const renewedIncoming = { messageId: "qa-incoming-2", traffic: "incoming", timestamp: iso(1), sender: { source: "contact" } };
const context = { notBefore, now: Date.now() };
const snapshots = new Map();

test("administration service is excluded even when assigned to a sales advisor", () => {
  const administration = { ...contact(profiles[0]), custom_fields: [
    { slug: "atn_area", value: "Ventas" },
    { slug: "atn_servicio", value: "Administración de inmuebles" },
  ] };
  const snapshot = buildRespondSnapshot({ contact: administration, messages: [incoming], profiles, messagePagesRead: 1 });
  assert.equal(snapshot.sales_relevant, false);
});

function applyEvent({ actor = profiles[0], status = "open", messages = [incoming], eventId }) {
  const previous = snapshots.get(contactId) || null;
  const snapshot = buildRespondSnapshot({
    contact: contact(actor, status), messages, profiles, existingSnapshot: previous,
    messagePagesRead: 1, eventOccurredAt: messages.at(-1)?.timestamp || iso(1),
  });
  snapshot.id = previous?.id || "qa-stable-snapshot-id";
  snapshot.recoverySignal = classifyRecoverySnapshot(snapshot, { ...context, now: Date.now() });
  snapshots.set(contactId, snapshot);
  return { eventId, snapshot };
}

function views(snapshot) {
  const profileMap = new Map(profiles.map((profile) => [profile.id, profile]));
  const items = workCenter.buildWorkItems({ snapshots: [snapshot], profilesById: profileMap });
  const mineA = workCenter.buildWorkItems({ profileId: profiles[0].id, snapshots: [snapshot], profilesById: profileMap });
  const mineB = workCenter.buildWorkItems({ profileId: profiles[1].id, snapshots: [snapshot], profilesById: profileMap });
  return {
    manager: consolidateWorkItems(items),
    mineA: consolidateWorkItems(mineA),
    mineB: consolidateWorkItems(mineB),
    summary: workCenter.calculateSummary({ snapshots: [snapshot] }),
  };
}

test("nuevo entrante genera señal verificable en Mi Trabajo y Mi Gerencia", () => {
  const { snapshot } = applyEvent({ eventId: "qa-event-incoming" });
  const shown = views(snapshot);
  assert.equal(snapshot.recoverySignal.status, "atencion_pendiente_verificada");
  assert.equal(shown.summary.waitingResponses, 1);
  assert.equal(shown.mineA.length, 1);
  assert.equal(shown.mineB.length, 0);
  assert.equal(shown.manager.length, 1);
  assert.equal(shown.manager[0].recoveryStatus, "atencion_pendiente_verificada");
  assert.equal(shown.manager[0].ownerId, profiles[0].id);
  assert.match(shown.manager[0].nextAction, /Revisar conversación/);
});

test("respuesta humana posterior y cierre retiran el pendiente", () => {
  const answered = applyEvent({ messages: [incoming, humanReply], eventId: "qa-event-human-reply" }).snapshot;
  assert.equal(answered.respond_last_human_outbound_at, humanReply.timestamp);
  assert.equal(answered.recoverySignal.status, "resuelta");
  assert.equal(views(answered).summary.waitingResponses, 0);
  assert.equal(views(answered).manager.length, 0);
  const closed = applyEvent({ status: "closed", messages: [incoming], eventId: "qa-event-close" }).snapshot;
  assert.equal(closed.respond_unanswered_since, null);
  assert.equal(closed.recoverySignal.status, "resuelta");
  assert.equal(views(closed).manager.length, 0);
});

test("reasignación cambia responsable sin conservar la señal del asesor anterior", () => {
  const moved = applyEvent({ actor: profiles[1], messages: [renewedIncoming], eventId: "qa-event-reassign" }).snapshot;
  const shown = views(moved);
  assert.equal(moved.mapped_profile_id, profiles[1].id);
  assert.equal(moved.recoverySignal.status, "atencion_pendiente_verificada");
  assert.equal(shown.mineA.length, 0);
  assert.equal(shown.mineB.length, 1);
  assert.equal(shown.manager.length, 1);
  assert.equal(shown.manager[0].ownerId, profiles[1].id);
});

test("evento repetido conserva Contact ID y una sola prioridad visible", () => {
  const first = applyEvent({ actor: profiles[1], messages: [renewedIncoming], eventId: "qa-duplicate-event" }).snapshot;
  const second = applyEvent({ actor: profiles[1], messages: [renewedIncoming], eventId: "qa-duplicate-event" }).snapshot;
  assert.equal(snapshots.size, 1);
  assert.equal(first.respond_contact_id, second.respond_contact_id);
  assert.equal(first.id, second.id);
  const duplicateRows = workCenter.buildWorkItems({ snapshots: [first, second] });
  assert.equal(consolidateWorkItems(duplicateRows).length, 1);
  assert.equal(views(second).summary.waitingResponses, 1);
});

test("histórico sigue retenido y la UI usa las dos vistas existentes", () => {
  const hold = readFileSync(new URL("../lib/respondDegradedMode.js", import.meta.url), "utf8");
  const rpc = readFileSync(new URL("../supabase/migrations/20261201010000_respond_recovery_pilot_allowlist.sql", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../pages/api/cron/respond-webhook-worker.js", import.meta.url), "utf8");
  const myWork = readFileSync(new URL("../pages/mi-trabajo.js", import.meta.url), "utf8");
  const myManagement = readFileSync(new URL("../pages/ejecutivo/mi-gerencia.js", import.meta.url), "utf8");
  assert.match(hold, /RESPOND_COMMERCIAL_HOLD = true/);
  assert.match(rpc, /p_not_before/);
  assert.match(rpc, /event_occurred_at\s*>=\s*p_not_before/i);
  assert.match(rpc, /received_at\s*>=\s*p_not_before/i);
  assert.match(worker, /recoveryNotBefore/);
  assert.match(myWork, /WorkCenterView type="advisor"/);
  assert.match(myManagement, /WorkCenterView type="manager"/);
  assert.match(viewSource, /consolidateWorkItems\(data\?\.workList \|\| \[\]\)/);
  assert.match(viewSource, /<WorkTable items=\{visibleItems\}/);
  assert.match(viewSource, /<AdvisorTable advisors=\{data\?\.advisorRows \|\| \[\]\}/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { eligibleCommercialContact, readableCommercialHistory, currentRespondContactMatches, parseJournalInput, validContactId } from "../lib/ejecutivo/commercialContactJournal.mjs";

const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const contact = { metadata: { sync_mode: "direct_poll_live" }, respond_conversation_status: "open",
  respond_record_active: true, respond_blocked: false, sales_relevant: true, atn_area: "Ventas", atn_servicio: "Compra" };

test("sólo Contact IDs públicos válidos y conversaciones comerciales vigentes entran al diario", () => {
  assert.equal(validContactId("604399473"), true);
  for (const id of ["", "abc", "1,2", "604399473/other", "123456789012345678901"]) assert.equal(validContactId(id), false);
  assert.equal(eligibleCommercialContact(contact), true);
  assert.equal(eligibleCommercialContact({ ...contact, atn_area: "Administración" }), false);
  assert.equal(eligibleCommercialContact({ ...contact, atn_servicio: "Administración de inmuebles" }), false);
  assert.equal(eligibleCommercialContact({ ...contact, metadata: { sync_mode: "historic" } }), false);
  assert.equal(eligibleCommercialContact({ ...contact, respond_conversation_status: "closed" }), false);
  assert.equal(readableCommercialHistory({ ...contact, respond_conversation_status: "closed" }), true);
  assert.equal(readableCommercialHistory({ ...contact, respond_conversation_status: "closed", respond_record_active: false }), true);
  assert.equal(readableCommercialHistory({ ...contact, atn_area: "Administración", respond_conversation_status: "closed" }), false);
  assert.equal(readableCommercialHistory({ ...contact, metadata: { sync_mode: "historic" } }), false);
  assert.equal(eligibleCommercialContact({ ...contact, respond_blocked: true }), false);
});

test("nota ordinaria no se convierte en intervención formal", () => {
  assert.deepEqual(parseJournalInput({ kind: "note", observation: "  Revisé la consulta  " }),
    { kind: "note", observation: "Revisé la consulta", agreedAction: "", reviewOn: null });
  assert.match(parseJournalInput({ kind: "intervention", observation: "Revisé" }).error, /acción acordada/);
  assert.equal(parseJournalInput({ kind: "intervention", observation: "Revisé", agreedAction: "Llamar mañana", reviewOn: "2026-12-22" }).kind, "intervention");
  assert.match(parseJournalInput({ kind: "intervention", observation: "x".repeat(501), agreedAction: "Llamar" }).error, /500/);
  assert.match(parseJournalInput({ kind: "intervention", observation: "Revisé", agreedAction: "x".repeat(221) }).error, /220/);
  assert.match(parseJournalInput({ kind: "note", observation: "Revisé", reviewOn: "2026-02-31" }).error, /Fecha/);
});

test("una escritura exige estado abierto y responsable vigente en Respond.io", () => {
  const snapshot = { ...contact, respond_contact_id: "604399473", respond_assignee_id: "advisor-1" };
  const current = { id: 604399473, status: "open", assignee: { id: "advisor-1" },
    custom_fields: [{ slug: "atn_area", value: "Ventas" }] };
  assert.equal(currentRespondContactMatches(snapshot, current), true);
  assert.equal(currentRespondContactMatches(snapshot, { ...current, status: "closed" }), false);
  assert.equal(currentRespondContactMatches(snapshot, { ...current, assignee: { id: "advisor-2" } }), false);
  assert.equal(currentRespondContactMatches(snapshot, { ...current, blocked: true }), false);
  assert.equal(currentRespondContactMatches(snapshot, { ...current, custom_fields: [{ slug: "atn_area", value: "Administración" }] }), false);
  assert.equal(currentRespondContactMatches(snapshot, { ...current, id: 99 }), false);
});

test("el servidor autentica, valida alcance y separa nota de intervención atómica", () => {
  const api = source("pages/api/ejecutivo/respond-contact-journal.js");
  const ui = source("components/ejecutivo/WorkCenterView.js");
  const sql = source("supabase/migrations/20261222035815_commercial_contact_journal.sql");
  assert.match(api, /scoped\.auth\.getUser\(\)/);
  assert.match(api, /canReadCurrentCommercialView\(actor\)/);
  assert.match(api, /eligibleCommercialContact\(contact\)/);
  assert.match(api, /req\.method === "POST" \? !canWriteNote : !readableCommercialHistory\(contact\)/);
  assert.match(api, /if \(input\.kind === "note"\)/);
  assert.match(api, /admin\.rpc\("create_respond_management_intervention"/);
  assert.match(sql, /grant all on public\.gv_commercial_contact_notes to service_role/);
  assert.match(sql, /revoke all on function public\.create_respond_management_intervention\(uuid, text, uuid, text, text, date, text\) from public, anon, authenticated/);
  assert.match(sql, /security definer[\s\S]*?v_role not in \('admin', 'gerente_ventas'\)/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /respond_last_synced_at between now\(\) - interval '2 hours' and now\(\)/);
  assert.match(api, /if \(!isCurrentLiveSnapshot\(contact\)\)/);
  assert.match(api, /fetchRespondContact\(contactId\)/);
  assert.match(api, /currentRespondContactMatches\(contact, currentRespond\)/);
  assert.match(api, /actor\.role_id === "admin"\s*\? "id,intervention_id,actor_profile_id,event_type,new_status,review_on,notes,created_at"/);
  assert.match(ui, /onClick=\{\(\) => openContactJournal\(contact, "note"\)\}/);
  assert.match(ui, /onClick=\{\(\) => openContactJournal\(contact, "intervention"\)\}/);
  assert.match(ui, /onPick=\{openCartera\}/);
  assert.match(ui, /Consultar historial por Contact ID/);
  assert.match(ui, /draft\.readOnly \? "La conversación no está abierta/);
  assert.doesNotMatch(api, /sendRespond|respond\.io\/api/);
});

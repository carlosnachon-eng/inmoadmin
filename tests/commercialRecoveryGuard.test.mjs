import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { currentSalesEdges, isHistoricalIntervention, recoveryNotBefore, recoveryReadEnabled, recoveryPilotContactIds, classifyRecoverySnapshot, isVerifiedSalesRentalSnapshot, scopeVerifiedSalesRentalManagementData } from "../lib/ejecutivo/commercialRecoveryGuard.mjs";

test("supervision accepts only active current sales edges", () => {
  const base = { active: true, scope: "ventas", starts_on: "2026-11-01", ends_on: null };
  const variants = [base,
    { ...base, active: false }, { ...base, scope: "operaciones" },
    { ...base, starts_on: "2026-12-01" }, { ...base, ends_on: "2026-11-28" },
    { ...base, starts_on: null }, { ...base, ends_on: "2026-11-29" }];
  assert.deepEqual(currentSalesEdges(variants, "2026-11-29"), [base, variants[6]]);
});

test("pre-cutover interventions remain historical without changing records", () => {
  assert.equal(isHistoricalIntervention({ created_at: "2026-08-17T00:00:00Z", status: "pendiente" }), true);
  assert.equal(isHistoricalIntervention({ created_at: "2026-11-29T00:00:00Z", status: "pendiente" }), false);
});

test("manager snapshot scope requires verified sale or rent and excludes administration", () => {
  const base = { sales_relevant: true, atn_area: "Ventas", atn_servicio: "Renta de departamento" };
  assert.equal(isVerifiedSalesRentalSnapshot(base), true);
  assert.equal(isVerifiedSalesRentalSnapshot({ ...base, atn_servicio: "Compra de casa" }), true);
  assert.equal(isVerifiedSalesRentalSnapshot({ ...base, atn_servicio: "Administración de inmuebles" }), false);
  assert.equal(isVerifiedSalesRentalSnapshot({ ...base, atn_servicio: "" }), false);
  assert.equal(isVerifiedSalesRentalSnapshot({ ...base, atn_area: "Administración" }), false);
});

test("manager manual opportunities, linked appointments and interventions exclude administration and unknown scope", () => {
  const opportunities = [
    { id: "sale", propiedades: { operacion: "sale" } },
    { id: "rental", propiedades: { operacion: "rental" } },
    { id: "admin", respond_metadata: { atn_area: "Administración", atn_servicio: "Administración de inmuebles" }, propiedades: { operacion: "rental" } },
    { id: "unknown", propiedades: null },
  ];
  const citas = ["sale", "rental", "admin", "unknown", null].map((id) => ({ id: `cita-${id}`, source_opportunity_id: id }));
  const interventions = [
    { id: "i-sale", indicators: { opportunityId: "sale" } },
    { id: "i-admin", indicators: { opportunityId: "admin" } },
    { id: "i-unknown", indicators: { contextKey: "advisor:1:signal:unknown" } },
    { id: "i-rental", indicators: { contextKey: "opportunity:rental:overdue" } },
  ];
  const result = scopeVerifiedSalesRentalManagementData({ opportunities, citas, interventions });
  assert.deepEqual(result.opportunities.map((row) => row.id), ["sale", "rental"]);
  assert.deepEqual(result.citas.map((row) => row.id), ["cita-sale", "cita-rental"]);
  assert.deepEqual(result.interventions.map((row) => row.id), ["i-sale", "i-rental"]);
  assert.equal(result.opportunities.reduce((sum, row) => sum + Number(row.estimated_commission || 0), 0), 0);
});

test("manager metrics cannot infer sale or rental from a generic closure or follow-up", () => {
  const work = readFileSync(new URL("../pages/api/ejecutivo/work-center.js", import.meta.url), "utf8");
  assert.match(work, /const managerSalesScope = profile\.role_id === "gerente_ventas"/);
  assert.match(work, /const managerScope = managerSalesScope \? scopeVerifiedSalesRentalManagementData/);
  assert.match(work, /const seguimientosQuery = scopedAdvisorIdList\.length && !managerSalesScope/);
  assert.match(work, /const cierresQuery = scopedAdvisorIdList\.length && !managerSalesScope/);
  assert.match(work, /const unstructuredCierresQuery = scopedAdvisorIdList\.length && !managerSalesScope/);
  assert.match(work, /cerradoNuevo: monthClosedNew/);
  assert.match(work, /const monthClosedNew = managerSalesScope \? null/);
  assert.match(work, /citasEquipo: managerSalesScope \? null/);
});

test("full scan stays blocked; manager can view verified unassigned sales and rentals but not admin controls", () => {
  const sync = readFileSync(new URL("../pages/api/ejecutivo/respond-sync.js", import.meta.url), "utf8");
  const handler = sync.slice(sync.indexOf("export default async function handler"));
  assert.ok(handler.indexOf('return res.status(410)') < handler.indexOf('const env = assertSupabaseEnvironment()'));
  const work = readFileSync(new URL("../pages/api/ejecutivo/work-center.js", import.meta.url), "utf8");
  assert.match(work, /unassignedSnapshotsQuery = \(profile\.role_id === "admin" \|\| managerWideScope\)/);
  assert.match(work, /profile\.role_id === "admin" \|\| profile\.role_id === "consultora_negocios" \|\| managerWideScope/);
  // Dirección autorizó ahora a gerente_ventas para todos los asesores comerciales.
  assert.match(work, /const managerWideScope = managerSalesScope;/);
  assert.match(work, /profile\.role_id !== "gerente_ventas" \|\| isVerifiedSalesRentalSnapshot\(row\)/);
  assert.match(work, /currentSalesEdges\(edgesRes\.data, today\)/);
  assert.match(work, /respondFullReconciliation: false/);
  const worker = readFileSync(new URL("../pages/api/cron/respond-webhook-worker.js", import.meta.url), "utf8");
  assert.match(worker, /profile\.role_id !== "admin"\) return null/);
});

test("recovery read and worker boundary fail closed outside DEV", () => {
  const env = { SUPABASE_ENVIRONMENT: "dev", VERCEL_ENV: "preview", RESPOND_RECOVERY_NOT_BEFORE: "2026-11-28T00:00:00Z", RESPOND_RECOVERY_READ_ENABLED: "true" };
  assert.equal(recoveryNotBefore(env), "2026-11-28T00:00:00.000Z");
  assert.equal(recoveryReadEnabled(env), true);
  assert.equal(recoveryReadEnabled({ ...env, VERCEL_ENV: "production" }), false);
  assert.throws(() => recoveryNotBefore({ ...env, RESPOND_RECOVERY_NOT_BEFORE: "" }));
  const prod = { ...env, SUPABASE_ENVIRONMENT: "production", VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://bnzrnizrmonjxlktbhlp.supabase.co", RESPOND_RECOVERY_DIRECTION_ONLY: "true", RESPOND_RECOVERY_PILOT_ENABLED: "true", RESPOND_RECOVERY_CONTACT_IDS: '["101"]' };
  assert.equal(recoveryReadEnabled(prod), true);
  assert.equal(recoveryReadEnabled({ ...prod, RESPOND_RECOVERY_DIRECTION_ONLY: "false" }), false);
  assert.equal(recoveryReadEnabled({ ...prod, RESPOND_RECOVERY_PILOT_ENABLED: "false" }), false);
  assert.equal(recoveryReadEnabled({ ...prod, NEXT_PUBLIC_SUPABASE_URL: "https://hjfwjnejbcpmknvfpdcq.supabase.co" }), false);
});

test("pilot accepts only a distinct DEV allowlist of at most ten contacts", () => {
  const env = { SUPABASE_ENVIRONMENT: "dev", VERCEL_ENV: "preview", RESPOND_RECOVERY_NOT_BEFORE: "2026-11-28T00:00:00Z", RESPOND_RECOVERY_PILOT_ENABLED: "true", RESPOND_RECOVERY_CONTACT_IDS: '["101","202"]' };
  assert.deepEqual(recoveryPilotContactIds(env), ["101", "202"]);
  assert.throws(() => recoveryPilotContactIds({ ...env, VERCEL_ENV: "production" }));
  assert.throws(() => recoveryPilotContactIds({ ...env, RESPOND_RECOVERY_PILOT_ENABLED: "false" }));
  assert.throws(() => recoveryPilotContactIds({ ...env, RESPOND_RECOVERY_CONTACT_IDS: '["101","101"]' }));
  assert.throws(() => recoveryPilotContactIds({ ...env, RESPOND_RECOVERY_CONTACT_IDS: JSON.stringify(Array.from({ length: 11 }, (_, i) => String(i))) }));
  assert.throws(() => recoveryPilotContactIds({ ...env, RESPOND_RECOVERY_CONTACT_IDS: '["101", "outside contact"]' }));
  const receiver = readFileSync(new URL("../pages/api/webhooks/respond.js", import.meta.url), "utf8");
  assert.ok(receiver.indexOf("recoveryPilotContactIds()") < receiver.indexOf("commercialQueueEligible(event)"));
  assert.match(receiver, /const pilotEnabled = process\.env\.RESPOND_RECOVERY_PILOT_ENABLED === "true"/);
  assert.match(receiver, /recoveryPilotContactIds\(\)\.includes\(String\(event\.respondContactId \|\| ""\)\)/);
  assert.match(receiver, /if \(!incrementalEnabled && !pilotContact\) assertRespondIncrementalWebhooksEnabled\(\)/);
  assert.match(receiver, /skipped: "outside_recovery_pilot"/);
  assert.match(receiver, /skipped: "outside_recovery_window"/);
  assert.ok(receiver.indexOf('skipped: "outside_recovery_pilot"') < receiver.indexOf("commercialQueueEligible(event)"));
  const worker = readFileSync(new URL("../pages/api/cron/respond-webhook-worker.js", import.meta.url), "utf8");
  assert.match(worker, /const pilot = pilotMode === true/);
  assert.match(worker, /if \(!pilot\) assertRespondIncrementalWorkerEnabled\(\)/);
  assert.match(worker, /pilot \? \{ p_not_before: notBefore, p_allowed_contact_ids: allowedContactIds \} : \{\}/);
  assert.match(worker, /if \(!pilot\) \{\s*try \{ result\.outboundOriginReconciliation = await reconcilePendingRespondOutgoingOrigins/);
  const cron = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.match(cron, /\/api\/cron\/respond-recovery-worker/);
  const pilotRoute = readFileSync(new URL("../pages/api/cron/respond-recovery-worker.js", import.meta.url), "utf8");
  assert.match(pilotRoute, /respondWebhookWorker\(req, res, true\)/);
  const rpc = readFileSync(new URL("../supabase/migrations/20261201010000_respond_recovery_pilot_allowlist.sql", import.meta.url), "utf8");
  assert.equal((rpc.match(/q\.respond_contact_id = any\(p_allowed_contact_ids\)/g) || []).length, 3);
  assert.match(rpc, /cardinality\(p_allowed_contact_ids\) not between 1 and 10/);
  assert.doesNotMatch(rpc, /drop function/);
  assert.match(rpc, /add column if not exists recovery_pilot boolean not null default false/);
  assert.equal((rpc.match(/q\.recovery_pilot = false/g) || []).length, 3);
  assert.equal((rpc.match(/q\.recovery_pilot = true/g) || []).length, 3);
  const work = readFileSync(new URL("../pages/api/ejecutivo/work-center.js", import.meta.url), "utf8");
  assert.match(work, /process\.env\.VERCEL_ENV !== "production" \|\| profile\.role_id === "admin"/);
  assert.match(work, /allowedPilotIds\.has\(String\(row\.respond_contact_id\)\)/);
});

test("fresh verified inbound is reviewed; human response, closure and stale coverage retire it", () => {
  const now = Date.parse("2026-11-28T02:00:00Z");
  const options = { now, notBefore: "2026-11-28T00:00:00Z" };
  const base = {
    mapped_profile_id: "advisor-1", respond_contact_id: "contact-1",
    respond_conversation_status: "open", respond_last_synced_at: "2026-11-28T01:59:00Z",
    respond_unanswered_since: "2026-11-28T01:50:00Z", respond_last_human_outbound_at: "2026-11-28T01:00:00Z",
    metadata: { unanswered_state: "waiting_inbound", message_pages_read: 1 },
  };
  assert.equal(classifyRecoverySnapshot(base, options).status, "atencion_pendiente_verificada");
  assert.equal(classifyRecoverySnapshot({ ...base, mapped_profile_id: null }, options).status, "requiere_revision");
  assert.equal(classifyRecoverySnapshot({ ...base, respond_last_human_outbound_at: "2026-11-28T01:51:00Z" }, options).status, "resuelta");
  assert.equal(classifyRecoverySnapshot({ ...base, respond_conversation_status: "closed" }, options).status, "resuelta");
  assert.equal(classifyRecoverySnapshot({ ...base, respond_last_synced_at: "2026-11-28T00:30:00Z" }, options).status, "datos_insuficientes");
  assert.equal(classifyRecoverySnapshot({ ...base, metadata: { unanswered_state: "waiting_inbound", message_pages_read: 0 } }, options).status, "datos_insuficientes");
});

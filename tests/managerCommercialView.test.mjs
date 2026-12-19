import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  canReadCurrentCommercialView,
  isManagerCommercialSnapshot,
  withoutReservedFinancials,
} from "../lib/ejecutivo/managerCommercialView.mjs";

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("sólo Dirección y gerente activo leen la supervisión comercial actual", () => {
  assert.equal(canReadCurrentCommercialView({ role_id: "admin", active: true }), true);
  assert.equal(canReadCurrentCommercialView({ role_id: "gerente_ventas", active: true }), true);
  for (const role_id of ["asesor", "consultora_negocios", "coord_operaciones"]) {
    assert.equal(canReadCurrentCommercialView({ role_id, active: true }), false);
  }
  assert.equal(canReadCurrentCommercialView({ role_id: "gerente_ventas", active: false }), false);
  assert.equal(canReadCurrentCommercialView(null), false);
});

test("la supervisión gerencial excluye Administración explícita y conserva Ventas/Rentas", () => {
  assert.equal(isManagerCommercialSnapshot({ sales_relevant: true, atn_area: "Ventas", atn_servicio: "Compra" }), true);
  assert.equal(isManagerCommercialSnapshot({ sales_relevant: true, atn_area: "Ventas", atn_servicio: "Renta" }), true);
  assert.equal(isManagerCommercialSnapshot({ sales_relevant: true, atn_area: null, atn_servicio: null }), true);
  assert.equal(isManagerCommercialSnapshot({ sales_relevant: true, atn_area: "Administración", atn_servicio: "Renta" }), false);
  assert.equal(isManagerCommercialSnapshot({ sales_relevant: true, atn_area: "Ventas", atn_servicio: "Administración de inmuebles" }), false);
  assert.equal(isManagerCommercialSnapshot({ sales_relevant: false, atn_area: "Ventas", atn_servicio: "Compra" }), false);
});

test("la API elimina indicadores financieros reservados aun en objetos anidados", () => {
  const original = { summary: { waitingResponses: 3, pipeline: 80000 }, managementSummary: { metaEquipo: 380000, cerradoNuevo: 50000 },
    interventions: [{ indicators: { initialSnapshot: { pipeline: 9000, effectiveCitas: 2 } }, events: [{ comparison: { pipeline: { before: 1, after: 2 } } }] }],
    opportunities: [{ budget: 2500000, estimated_commission: 70000 }] };
  const safe = withoutReservedFinancials(original);
  assert.equal(safe.summary.waitingResponses, 3);
  assert.equal(safe.summary.pipeline, undefined);
  assert.equal(safe.managementSummary.metaEquipo, undefined);
  assert.equal(safe.managementSummary.cerradoNuevo, undefined);
  assert.equal(safe.interventions[0].indicators.initialSnapshot.pipeline, undefined);
  assert.equal(safe.interventions[0].events[0].comparison.pipeline, undefined);
  assert.equal(safe.opportunities[0].estimated_commission, undefined);
  assert.equal(safe.opportunities[0].budget, 2500000);
  assert.equal(original.summary.pipeline, 80000);
});

test("las rutas de identidad y decisiones quedan separadas del acceso gerencial", () => {
  assert.match(source("pages/api/ejecutivo/respond-commercial-live.js"), /canReadCurrentCommercialView\(profile\)/);
  assert.match(source("pages/api/ejecutivo/respond-commercial-context.js"), /canReadCurrentCommercialView\(profile\)/);
  assert.match(source("pages/api/ejecutivo/respond-commercial-context.js"), /if \(!isDirection\)/);
  assert.match(source("pages/api/ejecutivo/respond-client-review.js"), /profile\.role_id === "admin"/);
  assert.match(source("pages/api/ejecutivo/respond-commercial-link.js"), /profile\.role_id !== "admin"/);
  assert.match(source("pages/api/ejecutivo/management-intervention.js"), /status === "cerrada_decision_tomada"/);
  assert.match(source("pages/api/ejecutivo/work-center.js"), /withoutReservedFinancials\(response\)/);
  assert.match(source("pages/ejecutivo/gerencia-ventas.js"), /new Set\(\["admin", "gerente_ventas", "consultora_negocios"\]\)/);
  assert.match(source("pages/api/ejecutivo/gerencia-ventas.js"), /closeColumnsForRole\(profile\.role_id\)/);
  assert.match(source("pages/api/ejecutivo/gerencia-ventas.js"), /profile\.role_id === "admin"/);
  assert.match(source("pages/api/ejecutivo/gerencia-ventas.js"), /getServerSupabase\(token\)/);
  assert.match(source("pages/api/ejecutivo/gerencia-ventas.js"), /if \(!profile\?\.active \|\| !ROLES\.has\(profile\.role_id\)\) return res\.status\(403\)/);
  assert.doesNotMatch(source("pages/ejecutivo/gerencia-ventas.js"), /META_MENSUAL_NUEVA|VALIDACION_HISTORICA|304450|380000/);
  assert.match(source("components/Layout.js"), /gerencia_ventas.*rolesPermitidos: \["admin", "gerente_ventas", "consultora_negocios"\]/);
});

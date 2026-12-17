import test from "node:test";
import assert from "node:assert/strict";
import { chooseOpportunityEvidence, extractRespondOpportunityContext } from "../lib/ejecutivo/respondOpportunityContext.mjs";

const now = Date.parse("2026-12-17T18:00:00Z");
const message = (text, timestamp = "2026-12-17T17:00:00Z", direction = "incoming") => ({ traffic: direction, timestamp, message: { text } });

test("recent explicit commercial context is labelled as declared, not verified deal", () => {
  const context = extractRespondOpportunityContext([message("Quiero comprar EMP-MV7662ZQ; presupuesto hasta $2,650,000 y agendar visita")], now);
  assert.equal(context.intent, "compra");
  assert.equal(context.propertyCode, "EMP-MV7662ZQ");
  assert.equal(context.budgetMxn, 2650000);
  assert.equal(context.stage, "visita solicitada");
  const evidence = chooseOpportunityEvidence({ snapshot: {}, context });
  assert.equal(evidence.stage.certainty, "declarado_no_calificado");
  assert.equal(evidence.followUpAt, null);
});

test("old, outbound or ambiguous context is not promoted", () => {
  const context = extractRespondOpportunityContext([
    message("Quiero comprar EMP-MV7662ZQ", "2026-11-01T17:00:00Z"),
    message("Presupuesto hasta 3 millones", "2026-12-17T17:00:00Z", "outgoing"),
    message("Busco comprar o rentar", "2026-12-17T17:00:00Z"),
  ], now);
  assert.equal(context.propertyCode, null);
  assert.equal(context.budgetMxn, null);
  assert.equal(context.intent, null);
});

test("structured opportunity and appointment win over chat mention", () => {
  const context = extractRespondOpportunityContext([message("Quiero visitar la casa")], now);
  const evidence = chooseOpportunityEvidence({ snapshot: { atn_fecha_proxima_accion: "2026-12-19" }, context,
    opportunity: { stage: "negociacion", next_action: "Revisar oferta" } });
  assert.equal(evidence.stage.value, "negociacion");
  assert.equal(evidence.stage.source, "oportunidad_inmoadmin");
  assert.equal(evidence.followUpAt, "2026-12-19");
});

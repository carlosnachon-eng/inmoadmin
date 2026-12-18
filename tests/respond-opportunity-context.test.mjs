import test from "node:test";
import assert from "node:assert/strict";
import { chooseOpportunityEvidence, commercialLinkKey, extractRespondOpportunityContext, phoneMatchDiagnostic, uniqueClientPhoneCandidate } from "../lib/ejecutivo/respondOpportunityContext.mjs";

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

test("only a unique exact Mexican phone yields a client candidate", () => {
  const contact = { id: "123", phone: "+52 222 123 4567" };
  assert.equal(uniqueClientPhoneCandidate(contact, [{ id: "a", telefono: "2221234567" }]).client.id, "a");
  assert.equal(uniqueClientPhoneCandidate(contact, [{ id: "a", telefono: "2221234567" }, { id: "b", telefono: "522221234567" }]).status, "telefono_ambiguo");
  assert.equal(uniqueClientPhoneCandidate(contact, [{ id: "a", telefono: "2221234568" }]).client, null);
  assert.equal(uniqueClientPhoneCandidate({ phone: "123" }, [{ id: "a", telefono: "123" }]).client, null);
});

test("stable link key deduplicates same client and property across contact IDs", () => {
  assert.equal(commercialLinkKey("client-1", "property-1"), commercialLinkKey("client-1", "property-1"));
  assert.notEqual(commercialLinkKey("client-1", "property-1"), commercialLinkKey("client-1", "property-2"));
  assert.equal(commercialLinkKey("client-1"), "commercial_link:client-1:sin_propiedad");
});

test("phone audit reports only shape and match class, never phone or client data", () => {
  const clients = [{ id: "a", telefono: "2221234567" }, { id: "b", telefono: "2221234567" }];
  const ambiguous = phoneMatchDiagnostic({ phone: "+52 222 123 4567" }, clients);
  assert.deepEqual(ambiguous, { format: "mx_52_10", source: "phone", status: "telefono_ambiguo" });
  assert.deepEqual(phoneMatchDiagnostic({ phone: "" }, clients), { format: "ausente", source: "ninguna", status: "sin_telefono_comparable" });
  assert.deepEqual(phoneMatchDiagnostic({ phone: "12345" }, clients), { format: "no_comparable", source: "ninguna", status: "sin_telefono_comparable" });
  assert.deepEqual(phoneMatchDiagnostic({ identifier: "phone:+5212221234567" }, [{ id: "a", telefono: "2221234567" }]),
    { format: "mx_521_10", source: "identifier", status: "telefono_exacto_unico" });
  assert.doesNotMatch(JSON.stringify(ambiguous), /2221234567|\"a\"|\"b\"/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { executiveLiveSummary } from "../lib/ejecutivo/executiveLiveSummary.mjs";

const now = Date.parse("2026-12-17T18:00:00Z");
const recent = "2026-12-17T17:55:00Z";

test("no interpreta lectura ausente como cero actividad", () => {
  assert.equal(executiveLiveSummary(null, now), null);
  assert.equal(executiveLiveSummary({ ok: false }, now), null);
});

test("prioriza sólo pendientes actuales verificados, sin acusar al asesor", () => {
  const summary = executiveLiveSummary({ ok: true, contacts: [
    { contactId: "1", assigneeId: "a", assigneeName: "Asesor A", status: "atencion_pendiente_verificada", checkedAt: recent, waitingSince: "2026-12-17T12:00:00Z" },
    { contactId: "2", assigneeId: "a", assigneeName: "Asesor A", status: "resuelto", checkedAt: recent },
    { contactId: "3", status: "datos_insuficientes", checkedAt: recent },
    { contactId: "4", status: "atencion_pendiente_verificada", checkedAt: "2026-12-16T00:00:00Z", waitingSince: "2026-12-15T00:00:00Z" },
  ] }, now);
  assert.equal(summary.observed, 4);
  assert.equal(summary.fresh, 3);
  assert.equal(summary.pending, 1);
  assert.deepEqual(summary.priorities.map((row) => row.contactId), ["1"]);
  assert.deepEqual(summary.advisors.find((row) => row.id === "a"), {
    id: "a", name: "Asesor A", active: 2, pending: 1, attended: 1, review: 0, insufficient: 0,
  });
});

test("no cuenta un entrante sin espera verificable como pendiente", () => {
  const summary = executiveLiveSummary({ ok: true, contacts: [
    { contactId: "5", status: "atencion_pendiente_verificada", checkedAt: recent, waitingSince: null },
  ] }, now);
  assert.equal(summary.pending, 0);
  assert.equal(summary.insufficient, 1);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getOwnerReportPropertyPresentation } from "../lib/operaciones/ownerReportPresentation.js";

test("Ana Laura rent settled in November retains real December 3 date and shows late collection", () => {
  const data = getOwnerReportPropertyPresentation({
    property: { rent_amount: 11440 },
    contract: { monthly_rent: 11440 },
    payment: { amount: 11440, status: "pagado", payment_date: "2026-12-03", owner_liquidation_period: "2026-11" },
    collectedInPeriod: true,
    commission: 500,
  });
  assert.equal(data.status, "Cobrado después");
  assert.equal(data.rentAmount, 11440);
  assert.equal(data.netCollected, 10940);
});

test("Prisma 503: contract and receipt of 15000 prevail over outdated catalog rent of 14500", () => {
  const row = getOwnerReportPropertyPresentation({
    property: { name: "Prisma 503", rent_amount: 14500 },
    contract: { property_name: "Prisma 503", monthly_rent: 15000 },
    payment: { amount: 15000, status: "pagado" },
    collectedInPeriod: true,
    commission: 500,
  });
  assert.equal(row.rentAmount, 15000);
  assert.equal(row.rentSource, "contrato");
  assert.equal(row.commissionAmount, 500);
  assert.equal(row.netCollected, 14500);
  assert.equal(row.status, "Pagado");
});

test("Genova 05: contract in November but no scheduled rent is not labeled no contract", () => {
  const row = getOwnerReportPropertyPresentation({
    property: { name: "Genova 05", rent_amount: 5900 },
    contract: { property_name: "Genova 05", monthly_rent: 5900 },
  });
  assert.equal(row.status, "Sin cargo en corte");
  assert.equal(row.netCollected, null);
  assert.equal(row.rentSource, "contrato");
});

test("vacant unit uses a catalog reference without inventing a collection", () => {
  const row = getOwnerReportPropertyPresentation({
    property: { name: "Genova A06", rent_amount: 5900 },
  });
  assert.equal(row.rentAmount, 5900);
  assert.equal(row.rentSource, "catalogo");
  assert.equal(row.status, "Sin contrato activo");
  assert.equal(row.commissionAmount, null);
  assert.equal(row.netCollected, null);
});

test("rent received in another month is not shown as net collected", () => {
  const row = getOwnerReportPropertyPresentation({
    property: { rent_amount: 9000 },
    contract: { monthly_rent: 9000 },
    payment: { amount: 9000, status: "pagado" },
    collectedInPeriod: false,
    commission: 900,
  });
  assert.equal(row.status, "Fuera del corte");
  assert.equal(row.netCollected, null);
  assert.equal(row.commissionAmount, null);
});

test("orphan paid rent is explicitly marked without inventing a payment date", () => {
  const row = getOwnerReportPropertyPresentation({
    property: { name: "Genova A06", rent_amount: 5900 },
    contract: { property_name: "Genova A06", monthly_rent: 5900 },
    payment: { amount: 5900, status: "pagado", payment_date: null, _linkedFromPropertyName: true },
    collectedInPeriod: true,
    commission: 500,
  });
  assert.equal(row.status, "Pagado s/fecha");
  assert.equal(row.netCollected, 5400);
});

test("PDF calls presentation source and labels advances and pending historic adjustments", async () => {
  const source = await readFile(new URL("../pages/liquidaciones.js", import.meta.url), "utf8");
  assert.match(source, /getOwnerReportPropertyPresentation\(/);
  assert.match(source, /vista\.rentSource === "catalogo"/);
  assert.match(source, /Sin cargo en corte|vista\.status/);
  assert.match(source, /adelanto\\b/i);
  assert.match(source, /Pendiente \$\{fmt\(/);
});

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

test("November rents received in December appear as paid in December, not outside the cutoff", () => {
  const cases = [
    { name: "central dep 104 T1", amount: 5300, payment_date: "2026-12-07" },
    { name: "central dep 206 T2", amount: 5200, payment_date: "2026-12-01" },
  ];
  for (const payment of cases) {
    const row = getOwnerReportPropertyPresentation({
      property: { name: payment.name, rent_amount: payment.amount },
      contract: { monthly_rent: payment.amount },
      payment: { amount: payment.amount, status: "pagado", payment_date: payment.payment_date },
      collectedInPeriod: false,
      commission: payment.amount * .1,
    });
    assert.equal(row.status, "Cobrado en dic.");
    assert.equal(row.netCollected, null);
    assert.equal(row.commissionAmount, null);
  }
});

test("paid outside the period without actual date requests verification instead of inventing a month", () => {
  const row = getOwnerReportPropertyPresentation({
    property: { rent_amount: 9000 },
    contract: { monthly_rent: 9000 },
    payment: { amount: 9000, status: "pagado", payment_date: null },
    collectedInPeriod: false,
    commission: 900,
  });
  assert.equal(row.status, "Pagado s/fecha");
  assert.equal(row.netCollected, null);
});

test("a paid rent allocated to a different owner period names that period, not its receipt month", () => {
  const row = getOwnerReportPropertyPresentation({
    property: { rent_amount: 9000 },
    contract: { monthly_rent: 9000 },
    payment: { amount: 9000, status: "pagado", payment_date: "2026-12-03", owner_liquidation_period: "2026-11" },
    collectedInPeriod: false,
    commission: 900,
  });
  assert.equal(row.status, "Liquidado en nov.");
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
  assert.match(source, /pago\?\.status === "pagado" \? fmtFecha\(pago\.payment_date\)/);
  assert.match(source, /Las rentas cobradas en otro mes/);
  assert.match(source, /vista\.rentSource === "catalogo"/);
  assert.match(source, /Sin cargo en corte|vista\.status/);
  assert.match(source, /adelanto\\b/i);
  assert.match(source, /Pendiente \$\{fmt\(/);
});

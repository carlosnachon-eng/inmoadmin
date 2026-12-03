import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateOwnerLiquidation,
  maintenanceAlreadyInExpenses,
  paymentCollectedInPeriod,
  selectContractsForCashPeriod,
} from "../lib/operaciones/ownerLiquidation.js";

const ownerEmail = "owner@example.com";
const properties = [
  { id: "unit-205", name: "Departamento 205", owner_email: ownerEmail },
  { id: "unit-206", name: "Departamento 206", owner_email: ownerEmail },
];
const contracts = [
  { id: "lease-205", property_name: "Departamento 205", status: "activo",
    start_date: "2026-01-01", end_date: "2027-12-31", monthly_rent: 5200,
    commission_type: "porcentaje", commission_value: 10, rent_receiver: "inmobiliaria" },
  { id: "lease-206", property_name: "Departamento 206", status: "activo",
    start_date: "2026-01-01", end_date: "2027-12-31", monthly_rent: 5200,
    commission_type: "porcentaje", commission_value: 10, rent_receiver: "inmobiliaria" },
];
const payment = { contract_id: "lease-206", status: "pagado", amount: 5200,
  due_date: "2026-11-25", payment_date: "2026-12-01", recibido_por: "emporio" };

test("the November rent received on December 1 affects only December cash liquidation", () => {
  assert.equal(paymentCollectedInPeriod(payment, "2026-11"), false);
  assert.equal(paymentCollectedInPeriod(payment, "2026-12"), true);
  const inputs = { ownerEmail, properties, contracts, payments: [payment],
    ownerPayments: [], propertyExpenses: [], maintenanceTickets: [], cashMovements: [] };
  const november = calculateOwnerLiquidation({ ...inputs, period: "2026-11" });
  const december = calculateOwnerLiquidation({ ...inputs, period: "2026-12" });
  assert.equal(november.totalCollectedRent, 0);
  assert.equal(november.totalCommission, 0);
  assert.equal(december.totalCollectedRent, 5200);
  assert.equal(december.totalCommission, 520);
  assert.equal(december.totalLiquid, 4680);
});

test("historical paid payments without payment_date keep due_date as legacy fallback", () => {
  assert.equal(paymentCollectedInPeriod({ status: "pagado", due_date: "2026-11-05" }, "2026-11"), true);
  assert.equal(paymentCollectedInPeriod({ status: "atrasado", due_date: "2026-11-05" }, "2026-11"), false);
});

const tickets = [
  { title: "Reparación de humedad y refuerzo de ventana", description: "Humedad en ventanas",
    property_name: "Departamento 205", payer: "propietario", charged_amount: 3510,
    advance_paid: false, descontado_de_liquidacion: false, created_at: "2026-11-24T16:00:00Z" },
  { title: "Cambio de ventana", description: "Cambio de ventana y reparación de humedades",
    property_name: "Departamento 206", payer: "propietario", charged_amount: 3250,
    advance_paid: false, descontado_de_liquidacion: false, created_at: "2026-11-24T16:00:00Z" },
];
const expenses = [
  { property_name: "Departamento 205", paid_by: "propietario", category: "mantenimiento_comun",
    description: "Reforzamiento de ventana y reparacion de humedades", date: "2026-11-26", amount: 3510 },
  { property_name: "Departamento 206", paid_by: "propietario", category: "mantenimiento_comun",
    description: "Cambio de ventana, reparacion de humedad", date: "2026-11-26", amount: 3250 },
  { property_name: "Departamento 205", paid_by: "propietario", category: "otro",
    description: "Devolucion de deposito recibido al inicio por propietario", date: "2026-11-30", amount: 1690 },
];

test("two uniquely reconciled maintenance tickets are not charged again in next month", () => {
  assert.ok(maintenanceAlreadyInExpenses(tickets[0], expenses, tickets));
  assert.ok(maintenanceAlreadyInExpenses(tickets[1], expenses, tickets));
  const resultNov = calculateOwnerLiquidation({ ownerEmail, period: "2026-11", properties,
    contracts, payments: [], ownerPayments: [], propertyExpenses: expenses,
    maintenanceTickets: tickets, cashMovements: [] });
  assert.equal(resultNov.totalExpenses, 8450);
  const resultDec = calculateOwnerLiquidation({ ownerEmail, period: "2026-12", properties,
    contracts, payments: [], ownerPayments: [], propertyExpenses: expenses,
    maintenanceTickets: tickets, cashMovements: [] });
  assert.equal(resultDec.totalPriorMaintenance, 0);
  assert.equal(resultDec.priorBalance, -8450);
});

test("ambiguous duplicate expenses or mismatched descriptions do not silently reconcile", () => {
  assert.equal(maintenanceAlreadyInExpenses(tickets[0], [...expenses, { ...expenses[0] }], tickets), false);
  assert.equal(maintenanceAlreadyInExpenses(tickets[0], [{ ...expenses[0], description: "Pintura exterior" }], tickets), false);
  assert.equal(maintenanceAlreadyInExpenses(tickets[0], expenses, [...tickets, { ...tickets[0] }]), false);
});

test("late rent still belongs to December even if the lease ended on November 30", () => {
  const oldContract = { ...contracts[1], end_date: "2026-11-30", status: "terminado" };
  const decemberContracts = selectContractsForCashPeriod([oldContract], ["Departamento 206"], [payment], "2026-12");
  assert.equal(decemberContracts.length, 1);
  const result = calculateOwnerLiquidation({ ownerEmail, period: "2026-12",
    properties, contracts: [oldContract], payments: [payment], ownerPayments: [],
    propertyExpenses: [], maintenanceTickets: [], cashMovements: [] });
  assert.equal(result.totalCollectedRent, 5200);
  assert.equal(result.totalCommission, 520);
});

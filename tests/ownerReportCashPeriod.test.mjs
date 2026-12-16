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

test("Génova A06: orphan November payment is recovered by unique recently-ended lease", () => {
  const ownerEmail = "owner-genova@example.com";
  const properties = [{ id: "genova-a06", name: "Genova A06", owner_email: ownerEmail }];
  const contracts = [{ id: "genova-lease", property_name: "Genova A06",
    start_date: "2026-05-15", end_date: "2026-10-14",
    monthly_rent: 5900, commission_type: "fijo", commission_value: 500,
    status: "activo", rent_receiver: "inmobiliaria" }];
  const payments = [{ id: "genova-payment", contract_id: null, property_name: "Genova A06",
    amount: 5900, due_date: "2026-11-15", payment_date: null, status: "pagado", recibido_por: null }];
  const input = { ownerEmail, properties, contracts, payments,
    ownerPayments: [], propertyExpenses: [], maintenanceTickets: [], cashMovements: [] };
  const october = calculateOwnerLiquidation({ ...input, period: "2026-10" });
  const november = calculateOwnerLiquidation({ ...input, period: "2026-11" });
  assert.equal(october.totalCollectedRent, 0);
  assert.equal(november.totalCollectedRent, 5900);
  assert.equal(november.totalCommission, 500);
  assert.equal(november.totalLiquid, 5400);
  assert.equal(november.unlinkedPaidPayments.length, 1);
  assert.equal(november.unlinkedPaidPayments[0].contract_id, "genova-lease");
  assert.equal(november.unlinkedPaidPayments[0].payment_date, null);
});

test("orphan paid entries are not guessed for ambiguous contracts or stale leases", () => {
  const ownerEmail = "owner-genova@example.com";
  const properties = [{ name: "Genova A06", owner_email: ownerEmail }];
  const contract = { id: "lease1", property_name: "Genova A06",
    start_date: "2026-05-01", end_date: "2026-06-01", rent_receiver: "inmobiliaria" };
  const payments = [{ property_name: "Genova A06", contract_id: null, due_date: "2026-11-15",
    amount: 5900, status: "pagado" }];
  const base = { ownerEmail, properties, payments, ownerPayments: [],
    propertyExpenses: [], maintenanceTickets: [], cashMovements: [], period: "2026-11" };
  const stale = calculateOwnerLiquidation({ ...base, contracts: [contract] });
  assert.equal(stale.totalCollectedRent, 0);
  assert.equal(stale.unresolvedPaidPayments.length, 1);
  const ambiguous = calculateOwnerLiquidation({ ...base, contracts: [
    { ...contract, end_date: "2026-11-30" }, { ...contract, id: "lease2", end_date: "2026-11-30" },
  ] });
  assert.equal(ambiguous.totalCollectedRent, 0);
});

test("Prisma 101: November maintenance is discounted in November, not deferred", () => {
  const ownerEmail = "owner-prisma@example.com";
  const properties = [{ name: "Prisma 101", owner_email: ownerEmail }];
  const maintenanceTickets = [{
    property_name: "Prisma 101", payer: "propietario", charged_amount: 5047.90,
    created_at: "2026-11-13T22:00:00Z", descontado_de_liquidacion: false,
  }, {
    property_name: "Prisma 101", payer: "propietario", charged_amount: 2925,
    created_at: "2026-12-02T22:00:00Z", descontado_de_liquidacion: false,
  }];
  const base = { ownerEmail, properties, contracts: [], payments: [],
    ownerPayments: [], propertyExpenses: [], maintenanceTickets, cashMovements: [] };
  const november = calculateOwnerLiquidation({ ...base, period: "2026-11" });
  assert.equal(november.totalDiscountedMaintenance, 5047.90);
  assert.equal(november.netBeforePayments, -5047.90);
  const settled = calculateOwnerLiquidation({ ...base, period: "2026-12",
    maintenanceTickets: [{ ...maintenanceTickets[0], descontado_de_liquidacion: true }, maintenanceTickets[1]],
    ownerPayments: [{ owner_email: ownerEmail, period_key: "2026-11", status: "pagado", amount_paid: 0 }],
  });
  assert.equal(settled.totalPriorMaintenance, 0);
  assert.equal(settled.totalDiscountedMaintenance, 2925);
});

test("maintenance reconciled as an expense is not charged twice; direct receipt excludes charge", () => {
  const ownerEmail = "owner-prisma@example.com";
  const properties = [{ name: "Prisma 101", owner_email: ownerEmail }];
  const ticket = { property_name: "Prisma 101", payer: "propietario", charged_amount: 5047.90,
    title: "Reparación de lavabo y puerta", description: "Lavabo y puerta",
    created_at: "2026-11-13T22:00:00Z" };
  const propertyExpenses = [{ property_name: "Prisma 101", paid_by: "propietario",
    category: "mantenimiento_comun", amount: 5047.90, date: "2026-11-20",
    description: "Reparación de puerta y lavabo" }];
  const base = { ownerEmail, period: "2026-11", properties, contracts: [], payments: [],
    ownerPayments: [], cashMovements: [], propertyExpenses, maintenanceTickets: [ticket] };
  assert.equal(calculateOwnerLiquidation(base).totalDiscountedMaintenance, 0);
  assert.equal(calculateOwnerLiquidation(base).totalExpenses, 5047.90);
  assert.equal(calculateOwnerLiquidation({ ...base, propertyExpenses: [], maintenanceTickets: [
    { ...ticket, recibo_cobro_id: "receipt-1" },
  ] }).totalDiscountedMaintenance, 0);
});

test("Genova 05 ticket entered in December but executed and paid Nov 30 belongs only to November", () => {
  const ownerEmail = "adrian@example.com";
  const properties = [{ name: "Genova 05", owner_email: ownerEmail }];
  const ticket = { id: "genova-maint", property_name: "Genova 05", payer: "propietario",
    charged_amount: 2925, advance_paid: false, descontado_de_liquidacion: false,
    created_at: "2026-12-02T19:59:50Z", owner_liquidation_period: "2026-11",
    owner_liquidation_note: "Realizado y pagado a proveedor el 30 noviembre; capturado 2 diciembre" };
  const base = { ownerEmail, properties, contracts: [], payments: [], ownerPayments: [],
    propertyExpenses: [], maintenanceTickets: [ticket], cashMovements: [] };
  const nov = calculateOwnerLiquidation({ ...base, period: "2026-11" });
  const dec = calculateOwnerLiquidation({ ...base, period: "2026-12" });
  assert.equal(nov.totalDiscountedMaintenance, 2925);
  assert.equal(dec.totalDiscountedMaintenance, 0);
  assert.equal(dec.totalPriorMaintenance, 2925);
  assert.equal(ticket.created_at, "2026-12-02T19:59:50Z");
  const settled = calculateOwnerLiquidation({ ...base, period: "2026-12",
    ownerPayments: [{ owner_email: ownerEmail, period_key: "2026-11", status: "pagado", amount_paid: 0 }],
    maintenanceTickets: [{ ...ticket, descontado_de_liquidacion: true }],
  });
  assert.equal(settled.totalPriorMaintenance, 0);
});

test("Director confirms Adrian November historical opening balance zero without rewriting past payments", () => {
  const ownerEmail = "adrian@example.com";
  const base = { ownerEmail, period: "2026-11", properties: [], contracts: [],
    payments: [], propertyExpenses: [], maintenanceTickets: [], cashMovements: [],
    ownerPayments: [
      { owner_email: ownerEmail, period_key: "2026-10", status: "pagado_parcial", amount_paid: 121950 },
      { owner_email: ownerEmail, period_key: "2026-06", period_description: "Ajuste junio de 2026",
        status: "pendiente", total_liquid: 575, amount_paid: 0 },
    ],
  };
  const unresolved = calculateOwnerLiquidation(base);
  assert.equal(unresolved.pendingAdjustmentBalance, 575);
  const confirmations = [{ owner_email: ownerEmail, period_key: "2026-11",
    opening_balance: 0, confirmed_by: "Direccion",
    reason: "Saldo historico conciliado por instruccion expresa de Direccion" }];
  const confirmed = calculateOwnerLiquidation({ ...base, ownerBalanceConfirmations: confirmations });
  assert.equal(confirmed.priorBalance, 0);
  assert.equal(confirmed.pendingAdjustmentBalance, 0);
  assert.equal(confirmed.confirmedOpeningBalance, 0);
  const december = calculateOwnerLiquidation({ ...base, period: "2026-12",
    ownerBalanceConfirmations: confirmations });
  assert.equal(december.priorBalance, 0);
  assert.equal(december.pendingAdjustmentBalance, 0);
});

test("Ana Laura November rent received Dec 3 stays only in November owner liquidation when explicitly assigned", () => {
  const correctedPayment = {
    ...payment,
    id: "ana-november-payment",
    due_date: "2026-11-25",
    payment_date: "2026-12-03",
    owner_liquidation_period: "2026-11",
    owner_liquidation_note: "Direction confirmed November owner report; physically received December 3",
  };
  assert.equal(paymentCollectedInPeriod(correctedPayment, "2026-11"), true);
  assert.equal(paymentCollectedInPeriod(correctedPayment, "2026-12"), false);
  const inputs = { ownerEmail, properties, contracts, payments: [correctedPayment],
    ownerPayments: [], propertyExpenses: [], maintenanceTickets: [], cashMovements: [] };
  const november = calculateOwnerLiquidation({ ...inputs, period: "2026-11" });
  const december = calculateOwnerLiquidation({ ...inputs, period: "2026-12" });
  assert.equal(november.totalCollectedRent, 5200);
  assert.equal(november.totalCommission, 520);
  assert.equal(november.totalLiquid, 4680);
  assert.equal(december.totalCollectedRent, 0);
  assert.equal(december.totalCommission, 0);
  // The physical receipt date must remain the genuine December 3 value.
  assert.equal(correctedPayment.payment_date, "2026-12-03");
});

test("without an explicit owner period, a November rent paid Dec 3 still falls in December", () => {
  const normalPayment = { ...payment, payment_date: "2026-12-03", due_date: "2026-11-25" };
  assert.equal(paymentCollectedInPeriod(normalPayment, "2026-11"), false);
  assert.equal(paymentCollectedInPeriod(normalPayment, "2026-12"), true);
});

test("Ignacio: October rent already settled is excluded, December receipts of November rents are included once", () => {
  const ignacio = "ignacio@example.com";
  const properties = [
    { name: "central dep 104 T1", owner_email: ignacio },
    { name: "central dep 206 T2", owner_email: ignacio },
  ];
  const contracts = [
    { id: "c104", property_name: "central dep 104 T1", status: "activo", monthly_rent: 5300,
      start_date: "2026-09-01", end_date: "2027-09-01", rent_receiver: "inmobiliaria",
      commission_type: "porcentaje", commission_value: 10 },
    { id: "c206", property_name: "central dep 206 T2", status: "activo", monthly_rent: 5200,
      start_date: "2026-10-01", end_date: "2027-10-01", rent_receiver: "inmobiliaria",
      commission_type: "porcentaje", commission_value: 10 },
  ];
  const payments = [
    { id: "old-oct-104", property_name: "central dep 104 T1", contract_id: "c104",
      due_date: "2026-10-22", payment_date: "2026-11-07", amount: 5300, status: "pagado",
      recibido_por: "emporio", owner_liquidation_period: "2026-10" },
    { id: "nov-104", property_name: "central dep 104 T1", contract_id: "c104",
      due_date: "2026-11-22", payment_date: "2026-12-07", amount: 5300, status: "pagado",
      recibido_por: "emporio", owner_liquidation_period: "2026-11" },
    { id: "nov-206", property_name: "central dep 206 T2", contract_id: "c206",
      due_date: "2026-11-25", payment_date: "2026-12-01", amount: 5200, status: "pagado",
      recibido_por: "emporio", owner_liquidation_period: "2026-11" },
  ];
  const ownerBalanceConfirmations = [{ owner_email: ignacio, period_key: "2026-11",
    opening_balance: -22, confirmed_by: "Dirección", reason: "October settled previously" }];
  const base = { ownerEmail: ignacio, properties, contracts, payments, ownerPayments: [],
    propertyExpenses: [], maintenanceTickets: [], cashMovements: [], ownerBalanceConfirmations };
  const november = calculateOwnerLiquidation({ ...base, period: "2026-11" });
  assert.equal(november.collectedRentCount, 2);
  assert.deepEqual(new Set(november.collectedRents.map(p => p.id)), new Set(["nov-104", "nov-206"]));
  assert.equal(november.totalCollectedRent, 10500);
  assert.equal(november.totalCommission, 1050);
  assert.equal(november.priorBalance, -22);
  assert.equal(november.totalLiquid, 9428);
  assert.equal(paymentCollectedInPeriod(payments[0], "2026-11"), false);
  assert.equal(paymentCollectedInPeriod(payments[1], "2026-12"), false);
  assert.equal(paymentCollectedInPeriod(payments[2], "2026-12"), false);
  assert.equal(payments[1].payment_date, "2026-12-07");
  assert.equal(payments[2].payment_date, "2026-12-01");
});

test("owner report has a non-additive breakdown of cross-month receipts with commission and net", async () => {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(new URL("../pages/liquidaciones.js", import.meta.url), "utf8");
  assert.match(text, /Rentas de este corte cobradas posteriormente/);
  assert.match(text, /pagosPosterioresIncluidos\.map/);
  assert.match(text, /Administración", "Líquido incluido"/);
  assert.match(text, /Estos importes y sus comisiones ya estan incluidos/);
});

test("Kenza: $2,990 maintenance booked as condominio expense in settled November is never charged again in December", () => {
  const ownerEmail = "owner-kenza@example.com";
  const properties = [{ name: "Kenza", owner_email: ownerEmail }];
  const ticket = {
    id: "ticket-kenza-2990", property_name: "Kenza",
    title: "Mantenimiento a canceleria de baños",
    description: "Reparación de 2 canceles de baño y mantenimiento de boiler",
    payer: "propietario", charged_amount: 2990, advance_amount: 0,
    advance_paid: false, descontado_de_liquidacion: false,
    created_at: "2026-11-13T22:53:55Z",
  };
  const expense = {
    id: "expense-kenza-2990", property_name: "Kenza",
    category: "condominio", description: "Mantenimiento a canceleria",
    amount: 2990, paid_by: "propietario", date: "2026-11-17",
  };
  const cleaning = {
    property_name: "Kenza", category: "otro", description: "Servicio de limpieza",
    amount: 300, paid_by: "propietario", date: "2026-11-17",
  };
  const first = {
    ownerEmail, properties, period: "2026-11", contracts: [], payments: [],
    ownerPayments: [], cashMovements: [], propertyExpenses: [expense, cleaning],
    maintenanceTickets: [ticket],
  };
  assert.equal(maintenanceAlreadyInExpenses(ticket, first.propertyExpenses, first.maintenanceTickets), true);
  const november = calculateOwnerLiquidation(first);
  assert.equal(november.totalExpenses, 3290);
  assert.equal(november.totalDiscountedMaintenance, 0);
  const december = calculateOwnerLiquidation({
    ...first, period: "2026-12",
    ownerPayments: [{
      owner_email: ownerEmail, period_key: "2026-11",
      total_rent: 14500, total_commission: 1450,
      total_liquid: 9760, amount_paid: 9760, status: "pagado",
    }],
  });
  assert.equal(december.totalPriorMaintenance, 0);
  assert.equal(december.totalDiscountedMaintenance, 0);
  assert.equal(december.priorBalance, 0);
});

test("category-independent maintenance matching still rejects ambiguous and unrelated entries", () => {
  const ticket = {
    property_name: "Kenza", title: "Mantenimiento a canceleria de baños",
    payer: "propietario", charged_amount: 2990,
    created_at: "2026-11-13T22:53:55Z",
  };
  const expense = {
    property_name: "Kenza", category: "condominio",
    description: "Mantenimiento a canceleria", paid_by: "propietario",
    amount: 2990, date: "2026-11-17",
  };
  assert.equal(maintenanceAlreadyInExpenses(ticket, [expense, { ...expense }], [ticket]), false);
  assert.equal(maintenanceAlreadyInExpenses(ticket, [{ ...expense, description: "Reparación de motor" }], [ticket]), false);
  assert.equal(maintenanceAlreadyInExpenses(ticket, [{ ...expense, date: "2026-12-17" }], [ticket]), false);
  assert.equal(maintenanceAlreadyInExpenses(ticket, [expense], [ticket, { ...ticket }]), false);
  assert.equal(maintenanceAlreadyInExpenses(ticket, [{ ...expense, amount: 2500 }], [ticket]), false);
  assert.equal(maintenanceAlreadyInExpenses(ticket, [{ ...expense, property_name: "Otro" }], [ticket]), false);
});

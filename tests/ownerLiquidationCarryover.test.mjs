import test from "node:test";
import assert from "node:assert/strict";
import {
  administrationCommissionForPeriod,
  calculateOwnerLiquidation,
  firstMonthPlacementAdminWaived,
  firstNewPlacementRentPeriod,
} from "../lib/operaciones/ownerLiquidation.js";

const ownerEmail = "owner@example.com";
const properties = [{ name: "Prisma 1202", owner_email: ownerEmail }];
const contracts = [{
  id: "contract-1",
  property_name: "Prisma 1202",
  start_date: "2026-09-01",
  end_date: "2027-08-31",
  monthly_rent: 15600,
  commission_type: "porcentaje",
  commission_value: 10,
  rent_receiver: "inmobiliaria",
}];
const payments = [
  { contract_id: "contract-1", due_date: "2026-09-01", amount: 15600, status: "pagado", recibido_por: "emporio" },
  { contract_id: "contract-1", due_date: "2026-10-01", amount: 15600, status: "pagado", recibido_por: "emporio" },
];

test("renewal requires an explicit marker to waive monthly administration", () => {
  const regularRenewal = [{ property_name: "Prisma 1202", paid_by: "propietario", date: "2026-09-01", amount: 7800, description: "Comisión por renovación", notes: "" }];
  const exemptRenewal = [{ property_name: "Prisma 1202", paid_by: "propietario", date: "2026-09-01", amount: 15600, description: "Comisión por renovación", notes: "ADMIN_EXENTA_RENOVACION" }];
  assert.equal(administrationCommissionForPeriod(contracts[0], regularRenewal, "2026-09"), 1560);
  assert.equal(administrationCommissionForPeriod(contracts[0], exemptRenewal, "2026-09"), 0);
  assert.equal(administrationCommissionForPeriod(contracts[0], exemptRenewal, "2026-10"), 1560);
});

test("Daniela-style September debt carries into October after renewal waiver", () => {
  const propertyExpenses = [
    { property_name: "Prisma 1202", paid_by: "propietario", date: "2026-09-01", amount: 15600, description: "Comisión por renovación", notes: "ADMIN_EXENTA_RENOVACION" },
    { property_name: "Prisma 1202", paid_by: "propietario", date: "2026-09-15", amount: 3000, description: "septiembre" },
  ];
  const ownerPayments = [{
    owner_email: ownerEmail,
    period_key: "2026-08",
    status: "pagado",
    amount_paid: 0,
  }];

  const september = calculateOwnerLiquidation({
    ownerEmail,
    period: "2026-09",
    properties,
    contracts,
    payments,
    ownerPayments,
    propertyExpenses,
    maintenanceTickets: [],
    cashMovements: [],
  });
  assert.equal(september.totalCommission, 0);
  assert.equal(september.totalCommissionWaivedByRenewal, 1560);
  assert.equal(september.netBeforePayments, -3000);
  assert.equal(september.balance, 0);
  assert.equal(september.ownerDebt, 3000);

  const october = calculateOwnerLiquidation({
    ownerEmail,
    period: "2026-10",
    properties,
    contracts,
    payments,
    ownerPayments,
    propertyExpenses,
    maintenanceTickets: [],
    cashMovements: [],
  });
  assert.equal(october.priorBalance, -3000);
  assert.equal(october.priorOwnerDebt, 3000);
  assert.equal(october.totalCommission, 1560);
  assert.equal(october.totalLiquid, 11040);
  assert.equal(october.balance, 11040);
  assert.equal(october.ownerDebt, 0);
});

test("a full settlement is the carryover baseline", () => {
  const ownerPayments = [
    { owner_email: ownerEmail, period_key: "2026-08", status: "pagado", amount_paid: 999999 },
    { owner_email: ownerEmail, period_key: "2026-09", status: "pagado_parcial", amount_paid: 1000 },
  ];
  const result = calculateOwnerLiquidation({
    ownerEmail,
    period: "2026-10",
    properties,
    contracts,
    payments,
    ownerPayments,
    propertyExpenses: [],
    maintenanceTickets: [],
    cashMovements: [],
  });
  assert.equal(result.carryBasedOnSettledPeriod, "2026-08");
  assert.equal(result.priorBalance, 13040);
});

test("Ignacio November: new placements 205 and 206 waive their first administration month", () => {
  const ignacio = "ignacio@example.com";
  const novemberNew = [
    { id:"new-205",property_name:"central dep 205 T2",tenant_name:"Roberto Arturo Rivas Viveros",
      start_date:"2026-11-20",end_date:"2027-11-19",monthly_rent:5200,
      commission_type:"porcentaje",commission_value:10,rent_receiver:"inmobiliaria",
      status:"activo",notes:"ADMIN_EXENTA_PRIMER_MES:2026-11 | Nueva colocación" },
    { id:"new-206",property_name:"central dep 206 T2",tenant_name:"Jaime Nuñez Castillo",
      start_date:"2026-11-25",end_date:"2027-11-24",monthly_rent:5200,
      commission_type:"porcentaje",commission_value:10,rent_receiver:"inmobiliaria",
      status:"activo",notes:"ADMIN_EXENTA_PRIMER_MES:2026-11 | Nueva colocación" },
  ];
  assert.equal(administrationCommissionForPeriod(novemberNew[0], [], "2026-11"), 0);
  assert.equal(administrationCommissionForPeriod(novemberNew[1], [], "2026-11"), 0);
  assert.equal(administrationCommissionForPeriod(novemberNew[0], [], "2026-12"), 520);
  assert.equal(administrationCommissionForPeriod(novemberNew[1], [], "2026-12"), 520);

  const inputs = {
    ownerEmail: ignacio,
    period: "2026-11",
    contracts: novemberNew,
    properties: novemberNew.map(c => ({ id:c.id, name:c.property_name,owner_email:ignacio })),
    payments: novemberNew.map(c => ({
      contract_id:c.id,property_name:c.property_name,status:"pagado",recibido_por:"emporio",
      amount:5200,due_date:c.start_date,payment_date:c.id==="new-205" ? "2026-11-27":"2026-12-01",
      owner_liquidation_period:"2026-11"
    })),
    propertyExpenses: [],maintenanceTickets:[],ownerPayments:[],cashMovements:[]
  };
  const nov = calculateOwnerLiquidation(inputs);
  assert.equal(nov.totalCollectedRent, 10400);
  assert.equal(nov.totalCommission, 0);
  assert.equal(nov.totalCommissionAccrued, 0);
  assert.equal(nov.totalCommissionWaivedByFirstRent, 1040);
  assert.equal(nov.totalLiquid, 10400);
  const dec = calculateOwnerLiquidation({...inputs,period:"2026-12",payments:
    inputs.payments.map((p,i) => ({...p,owner_liquidation_period:"2026-12",
      due_date:i ? "2026-12-25":"2026-12-20",payment_date:i ? "2026-12-28":"2026-12-22"}))});
  assert.equal(dec.totalCommission, 1040);
  assert.equal(dec.totalCommissionWaivedByFirstRent, 0);
  assert.equal(dec.totalLiquid, 9360);
});

test("first placement helper excludes renewals to same tenant and uses first scheduled due month", () => {
  const newContract = { id:"new",property_name:"central dep 205 T2",tenant_name:"Nuevo Inquilino",
    start_date:"2026-11-20",notes:"" };
  const oldContract = { id:"old",property_name:"central dep 205 T2",tenant_name:"Antiguo Inquilino" };
  assert.equal(firstNewPlacementRentPeriod(newContract, [oldContract], "2026-11-20"), "2026-11");
  assert.equal(firstNewPlacementRentPeriod(newContract, [{...oldContract,tenant_name:"Nuevo Inquilino"}], "2026-11-20"), null);
  assert.equal(firstNewPlacementRentPeriod(newContract, [], "2026-12-05"), "2026-12");
  assert.equal(firstNewPlacementRentPeriod(newContract, [], ""), null);
  assert.equal(firstMonthPlacementAdminWaived({...newContract,notes:"ADMIN_EXENTA_PRIMER_MES:2026-11"}, "2026-11"),true);
  assert.equal(firstMonthPlacementAdminWaived({...newContract,notes:"ADMIN_EXENTA_PRIMER_MES:2026-11"}, "2026-12"),false);
});

test("PDF, monthly commission generation and owner settlement all honor first-rent waiver", async () => {
  const {readFile} = await import("node:fs/promises");
  const liquidation = await readFile(new URL("../pages/liquidaciones.js",import.meta.url),"utf8");
  const commissions = await readFile(new URL("../pages/comisiones.js",import.meta.url),"utf8");
  const contractsPage = await readFile(new URL("../pages/contratos.js",import.meta.url),"utf8");
  assert.match(liquidation,/Administración exenta por primer mes/);
  assert.match(liquidation,/administrationCommissionForPeriod\(contract, propertyExpenses, periodo\) > 0/);
  assert.match(commissions,/administrationCommissionForPeriod\(c, \[\], periodo\) > 0/);
  assert.match(contractsPage,/firstNewPlacementRentPeriod\(data, contracts, primerVencimiento\)/);
});

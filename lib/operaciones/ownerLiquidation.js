const normalizeAmount = (value) => Number(value) || 0;

export function contractActiveInPeriod(contract, period) {
  if (!contract || !/^\d{4}-\d{2}$/.test(String(period || ""))) return false;
  const start = `${period}-01`;
  const [year, month] = period.split("-").map(Number);
  const end = `${period}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}`;
  return (!contract.start_date || contract.start_date <= end)
    && (!contract.end_date || contract.end_date >= start);
}

export function selectContractsForPeriod(contracts = [], propertyNames = [], period = "") {
  const candidates = contracts.filter((row) => (
    propertyNames.includes(row.property_name) && contractActiveInPeriod(row, period)
  ));
  const byProperty = new Map();
  for (const row of candidates) {
    const key = row.property_name;
    const current = byProperty.get(key);
    if (!current) {
      byProperty.set(key, row);
      continue;
    }
    const currentActive = current.status === "activo";
    const rowActive = row.status === "activo";
    if (rowActive !== currentActive) {
      if (rowActive) byProperty.set(key, row);
      continue;
    }
    if (String(row.start_date || "") > String(current.start_date || "")) {
      byProperty.set(key, row);
    }
  }
  return [...byProperty.values()];
}

// Recupera cobros heredados sin contract_id cuando el inmueble y el contrato
// son inequívocos. Nunca inventa la fecha de pago: payment_date conserva null.
export function resolveOwnerCashPeriod(contracts = [], propertyNames = [], payments = [], period = "") {
  const ownerContracts = selectContractsForCashPeriod(contracts, propertyNames, payments, period);
  const ids = new Set(ownerContracts.map((c) => String(c.id)));
  const selectedPayments = payments.filter((p) => ids.has(String(p.contract_id)));
  const unlinked = payments.filter((p) => (
    !p.contract_id && p.status === "pagado"
    && propertyNames.includes(p.property_name)
    && paymentCollectedInPeriod(p, period)
  ));
  const unresolved = [];
  for (const payment of unlinked) {
    const paymentDue = String(payment.due_date || payment.payment_date || "");
    const candidates = contracts.filter((c) => (
      c.property_name === payment.property_name
      && (!c.start_date || c.start_date <= paymentDue)
      && (!c.end_date || (
        // Only a short overdue payment on a recently ended lease qualifies.
        (new Date(paymentDue + "T12:00:00Z") - new Date(c.end_date + "T12:00:00Z")) <= 62 * 86400000
      ))
    )).sort((a, b) => String(b.start_date || "").localeCompare(String(a.start_date || "")));
    const contract = candidates[0];
    if (!contract || (candidates[1] && String(candidates[1].start_date) === String(contract.start_date))) {
      unresolved.push(payment);
      continue;
    }
    if (selectedPayments.some((p) =>
      String(p.contract_id) === String(contract.id)
      && String(p.due_date || "") === paymentDue && p.status === "pagado"
    )) {
      unresolved.push(payment);
      continue;
    }
    if (!ids.has(String(contract.id))) {
      ownerContracts.push(contract);
      ids.add(String(contract.id));
    }
    selectedPayments.push({ ...payment, contract_id: contract.id, _linkedFromPropertyName: true });
  }
  return { ownerContracts, payments: selectedPayments, unresolvedPayments: unresolved };
}

export function administrationCommission(contract) {
  const value = normalizeAmount(contract?.commission_value);
  if (!value) return 0;
  return contract?.commission_type === "porcentaje"
    ? normalizeAmount(contract.monthly_rent) * value / 100
    : value;
}

export function maintenanceOwnerBalance(ticket) {
  const charge = normalizeAmount(ticket?.charged_amount);
  const advance = ticket?.advance_paid ? normalizeAmount(ticket.advance_amount) : 0;
  return Math.max(0, charge - advance);
}

const inPeriod = (value, period) => String(value || "").slice(0, 7) === period;

// El mes de imputacion contable puede diferir de la fecha de captura del ticket.
export const ownerMaintenancePeriod = (ticket) => (
  String(ticket?.owner_liquidation_period || ticket?.created_at || "").slice(0, 7)
);

// Por regla general el corte sigue la fecha efectiva de cobro.
// Cuando Direccion confirma expresamente que un cobro posterior pertenece
// a un mes previo, owner_liquidation_period prevalece SOLO para liquidaciones.
// La fecha real del cobro permanece intacta en payment_date y Caja.
export const paymentCollectedInPeriod = (payment, period) => (
  payment?.status === "pagado"
  && inPeriod(payment?.owner_liquidation_period || payment?.payment_date || payment?.due_date, period)
);

// Incluye contratos ya terminados cuando se cobra tardíamente una renta.
// El ingreso debe aparecer en el mes cobrado aun si el contrato venció el mes anterior.
export function selectContractsForCashPeriod(contracts = [], propertyNames = [], payments = [], period = "") {
  const active = selectContractsForPeriod(contracts, propertyNames, period);
  const ids = new Set(active.map((row) => String(row.id)));
  const receivedIds = new Set(payments.filter((p) => paymentCollectedInPeriod(p, period)).map((p) => String(p.contract_id)));
  const historicalReceived = contracts.filter((row) =>
    propertyNames.includes(row.property_name)
    && receivedIds.has(String(row.id))
    && !ids.has(String(row.id))
  );
  return [...active, ...historicalReceived];
}

// Evitar volver a cargar un trabajo ya incluido como gasto operativo.
// Sin vínculo explícito de ticket en la base, conciliamos únicamente coincidencias
// únicas de propiedad + importe + mes + descripción. Las ambiguas NO se concilian.
const maintenanceWords = (value) => new Set(
  (String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z]{5,}/g) || [])
    .map((word) => word.slice(0, 5))
    .filter((word) => !["sobre", "entre", "donde", "estan", "estan", "costo", "total", "hacer"].includes(word))
);
export function maintenanceAlreadyInExpenses(ticket, propertyExpenses = [], maintenanceTickets = []) {
  const month = ownerMaintenancePeriod(ticket);
  const amount = maintenanceOwnerBalance(ticket);
  if (ticket?.payer !== "propietario" || !amount || month.length !== 7 || ticket?.advance_paid) return false;
  const sameExpense = (row) => row?.property_name === ticket.property_name
    && row.paid_by === "propietario"
    // No depender de la categoria contable: gastos de la misma reparacion
    // tambien pueden clasificarse como "condominio" u "otro".
    // Se exige coincidencia univoca de propiedad, fecha, importe y descripcion.
    && inPeriod(row.date, month)
    && normalizeAmount(row.amount) === amount;
  const matches = propertyExpenses.filter(sameExpense);
  if (matches.length !== 1) return false;
  const sameTickets = maintenanceTickets.filter((row) => row?.payer === "propietario"
    && row.property_name === ticket.property_name
    && ownerMaintenancePeriod(row) === month
    && maintenanceOwnerBalance(row) === amount);
  if (sameTickets.length !== 1) return false;
  const terms = maintenanceWords([ticket.title, ticket.description].filter(Boolean).join(" "));
  const expenseTerms = maintenanceWords(matches[0].description);
  return [...terms].filter((term) => expenseTerms.has(term)).length >= 2;
}

const normalized = (value) => String(value || "").trim().toLowerCase();

const ownerCashAdjustmentsForPeriod = (cashMovements = [], propertyIds = [], period = "") => {
  const ids = new Set(propertyIds.map((id) => String(id)));
  const rows = cashMovements.filter((row) => (
    ids.has(String(row.reference_id))
    && row.reference_type === "property"
    && inPeriod(row.date, period)
    && (row.category === "ajuste_propietario" || row.category === "ajuste_comision_admin")
  ));
  const incomeRows = rows.filter((row) => row.category === "ajuste_propietario" && row.type === "entrada");
  const outflowRows = rows.filter((row) => row.category === "ajuste_propietario" && row.type === "salida");
  const commissionRows = rows.filter((row) => row.category === "ajuste_comision_admin" && row.type === "salida");
  return {
    rows,
    incomeRows,
    outflowRows,
    commissionRows,
    income: incomeRows.reduce((sum, row) => sum + normalizeAmount(row.amount), 0),
    outflows: outflowRows.reduce((sum, row) => sum + normalizeAmount(row.amount), 0),
    commission: commissionRows.reduce((sum, row) => sum + normalizeAmount(row.amount), 0),
  };
};

const previousPeriod = (period) => {
  const [year, month] = String(period || "").split("-").map(Number);
  if (!year || !month) return null;
  const date = new Date(Date.UTC(year, month - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

const nextPeriod = (period) => {
  const [year, month] = String(period || "").split("-").map(Number);
  if (!year || !month) return null;
  const date = new Date(Date.UTC(year, month, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

const renewalExpense = (row, propertyName, period) => (
  row?.property_name === propertyName
  && row?.paid_by === "propietario"
  && inPeriod(row?.date, period)
  && /\bADMIN_EXENTA_RENOVACION\b/i.test(String(row?.notes || ""))
);

// La exención del primer cobro se registra por contrato y periodo, no por
// propiedad: evita exentar accidentalmente a un inquilino anterior o una
// renovación. El código queda en notes para auditoría.
export const firstMonthPlacementAdminWaived = (contract, period) => (
  /^[0-9]{4}-[0-9]{2}$/.test(String(period || ""))
  && String(contract?.notes || "").includes(`ADMIN_EXENTA_PRIMER_MES:${period}`)
);

// Solo una colocación con inquilino diferente a los contratos anteriores.
// Las renovaciones del mismo inquilino no obtienen esta exención automática.
export function firstNewPlacementRentPeriod(contract, existingContracts = [], firstDueDate = "") {
  const due = String(firstDueDate || "");
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(due)
    || !contract?.property_name || !normalized(contract?.tenant_name)) return null;
  const alreadyTenant = existingContracts.some((previous) =>
    previous?.property_name === contract.property_name
    && normalized(previous?.tenant_name) === normalized(contract.tenant_name)
  );
  return alreadyTenant ? null : due.slice(0, 7);
}

export function administrationCommissionForPeriod(contract, propertyExpenses = [], period = "") {
  if (firstMonthPlacementAdminWaived(contract, period)) return 0;
  if (propertyExpenses.some((row) => renewalExpense(row, contract?.property_name, period))) return 0;
  return administrationCommission(contract);
}

function calculatePriorOwnerBalance({
  ownerEmail,
  period,
  propertyNames,
  propertyIds,
  contracts,
  payments,
  ownerPayments,
  propertyExpenses,
  cashMovements,
  ownerBalanceConfirmations = [],
}) {
  const confirmation = ownerBalanceConfirmations
    .filter((row) => row.owner_email === ownerEmail && row.period_key <= period)
    .sort((a,b) => String(b.period_key).localeCompare(String(a.period_key)))[0] || null;
  const priorSettlements = ownerPayments
    .filter((row) => row.owner_email === ownerEmail && row.status === "pagado" && row.period_key && row.period_key < period)
    .sort((a, b) => String(b.period_key).localeCompare(String(a.period_key)));
  const lastSettledPeriod = priorSettlements[0]?.period_key || null;

  // If there is no historical full settlement, only look at the immediately
  // preceding month. This avoids inventing long-running balances from legacy
  // records whose historical completeness is not guaranteed.
  let cursor = confirmation ? confirmation.period_key
    : lastSettledPeriod ? nextPeriod(lastSettledPeriod) : previousPeriod(period);
  let balance = confirmation ? normalizeAmount(confirmation.opening_balance) : 0;

  while (cursor && cursor < period) {
    const periodData = resolveOwnerCashPeriod(contracts, propertyNames, payments, cursor);
    const periodContracts = periodData.ownerContracts;
    const contractById = new Map(periodContracts.map((row) => [String(row.id), row]));
    const paidRents = periodData.payments.filter((row) => paymentCollectedInPeriod(row, cursor));
    const rentsReceivedByEmporio = paidRents.filter((row) => (
      paymentReceivedByEmporio(row, contractById.get(String(row.contract_id)), cashMovements, cursor)
    ));
    const emporioContractIds = new Set(rentsReceivedByEmporio.map((row) => String(row.contract_id)));
    const rent = rentsReceivedByEmporio.reduce((sum, row) => sum + normalizeAmount(row.amount), 0);
    const commission = periodContracts
      .filter((row) => emporioContractIds.has(String(row.id)))
      .reduce((sum, row) => sum + administrationCommissionForPeriod(row, propertyExpenses, cursor), 0);
    const expenses = propertyExpenses
      .filter((row) => propertyNames.includes(row.property_name) && row.paid_by === "propietario" && inPeriod(row.date, cursor))
      .reduce((sum, row) => sum + normalizeAmount(row.amount), 0);
    const paidToOwner = ownerPayments
      .filter((row) => row.owner_email === ownerEmail && row.period_key === cursor)
      .reduce((sum, row) => sum + normalizeAmount(row.amount_paid), 0);
    const adjustments = ownerCashAdjustmentsForPeriod(cashMovements, propertyIds, cursor);

    balance += rent + adjustments.income - commission - adjustments.commission - expenses - adjustments.outflows - paidToOwner;
    cursor = nextPeriod(cursor);
  }

  const pendingAdjustments = ownerPayments.filter((row) => (
    !confirmation
    && row.owner_email === ownerEmail
    && row.status === "pendiente"
    && /^ajuste\b/i.test(String(row.period_description || "").trim())
    && row.period_key
    && row.period_key < period
  ));
  const pendingAdjustmentBalance = pendingAdjustments.reduce((sum, row) => (
    sum + Math.max(0, normalizeAmount(row.total_liquid) - normalizeAmount(row.amount_paid))
  ), 0);

  return { balance: balance + pendingAdjustmentBalance, lastSettledPeriod, pendingAdjustments, pendingAdjustmentBalance };
}

export function paymentReceivedByEmporio(payment, contract, cashMovements = [], period = "") {
  const recordedReceiver = normalized(payment?.recibido_por);
  if (recordedReceiver === "emporio") return true;
  if (recordedReceiver === "propietario") return false;

  const contractReceiver = normalized(contract?.rent_receiver) || "inmobiliaria";
  if (contractReceiver === "inmobiliaria") return true;
  if (contractReceiver !== "propietario") return false;

  // Compatibilidad con registros históricos de contratos directos que no tienen
  // payments.recibido_por, pero sí la entrada física creada por Cobranza.
  const propertyName = normalized(payment?.property_name || contract?.property_name);
  const amount = normalizeAmount(payment?.amount);
  return Boolean(propertyName) && cashMovements.some((movement) => (
    movement?.type === "entrada"
    && movement?.category === "renta_cobrada"
    && (!period || inPeriod(movement.date, period))
    && normalized(movement.description).includes(propertyName)
    && (!amount || !normalizeAmount(movement.amount) || normalizeAmount(movement.amount) === amount)
  ));
}

export function calculateOwnerLiquidation({
  ownerEmail,
  period,
  properties = [],
  contracts = [],
  payments = [],
  ownerPayments = [],
  propertyExpenses = [],
  maintenanceTickets = [],
  cashMovements = [],
  ownerBalanceConfirmations = [],
}) {
  const ownerProperties = properties.filter((row) => row.owner_email === ownerEmail);
  const propertyNames = ownerProperties.map((row) => row.name).filter(Boolean);
  const propertyIds = ownerProperties.map((row) => row.id).filter(Boolean);
  const periodData = resolveOwnerCashPeriod(contracts, propertyNames, payments, period);
  const ownerContracts = periodData.ownerContracts;
  const collectedRents = periodData.payments.filter((row) => paymentCollectedInPeriod(row, period));
  const paidContractIds = new Set(collectedRents.map((row) => String(row.contract_id)));
  const contractById = new Map(ownerContracts.map((row) => [String(row.id), row]));
  const rentsReceivedByEmporio = collectedRents.filter((row) => (
    paymentReceivedByEmporio(row, contractById.get(String(row.contract_id)), cashMovements, period)
  ));
  const emporioContractIds = new Set(rentsReceivedByEmporio.map((row) => String(row.contract_id)));
  const totalCollectedRent = collectedRents.reduce((sum, row) => sum + normalizeAmount(row.amount), 0);
  const totalRent = rentsReceivedByEmporio.reduce((sum, row) => sum + normalizeAmount(row.amount), 0);
  const totalCommissionAccrued = ownerContracts
    .filter((row) => paidContractIds.has(String(row.id)))
    .reduce((sum, row) => sum + administrationCommissionForPeriod(row, propertyExpenses, period), 0);
  const baseRetainableCommission = ownerContracts
    .filter((row) => emporioContractIds.has(String(row.id)))
    .reduce((sum, row) => sum + administrationCommissionForPeriod(row, propertyExpenses, period), 0);
  const cashAdjustments = ownerCashAdjustmentsForPeriod(cashMovements, propertyIds, period);
  const totalRetainableCommission = baseRetainableCommission + cashAdjustments.commission;
  const totalCommissionWaivedByFirstRent = ownerContracts
    .filter((row) => paidContractIds.has(String(row.id)) && firstMonthPlacementAdminWaived(row, period))
    .reduce((sum, row) => sum + administrationCommission(row), 0);
  const totalCommissionWaivedByRenewal = ownerContracts
    .filter((row) => paidContractIds.has(String(row.id)) && !firstMonthPlacementAdminWaived(row, period))
    .reduce((sum, row) => sum + Math.max(0, administrationCommission(row) - administrationCommissionForPeriod(row, propertyExpenses, period)), 0);
  const propertySet = new Set(propertyNames);
  const expenses = propertyExpenses.filter((row) => (
    propertySet.has(row.property_name) && row.paid_by === "propietario" && inPeriod(row.date, period)
  ));
  const totalExpenses = expenses.reduce((sum, row) => sum + normalizeAmount(row.amount), 0);
  // Los trabajos del mes se descuentan en el mismo corte, no al siguiente.
  // Los pagados con recibo independiente quedan fuera de la liquidación.
  const discountedMaintenance = maintenanceTickets.filter((row) => (
    propertySet.has(row.property_name)
    && row.payer === "propietario"
    && maintenanceOwnerBalance(row) > 0
    && !row.fecha_cobro_propietario && !row.recibo_cobro_id
    && !maintenanceAlreadyInExpenses(row, propertyExpenses, maintenanceTickets)
    && ownerMaintenancePeriod(row) === period
  ));
  const totalDiscountedMaintenance = discountedMaintenance
    .reduce((sum, row) => sum + maintenanceOwnerBalance(row), 0);
  const priorPendingMaintenance = maintenanceTickets.filter((row) => (
    propertySet.has(row.property_name)
    && row.payer === "propietario"
    && row.descontado_de_liquidacion !== true
    && !row.fecha_cobro_propietario && !row.recibo_cobro_id
    && !maintenanceAlreadyInExpenses(row, propertyExpenses, maintenanceTickets)
    && ownerMaintenancePeriod(row) < period
    && maintenanceOwnerBalance(row) > 0
  ));
  const totalPriorMaintenance = priorPendingMaintenance
    .reduce((sum, row) => sum + maintenanceOwnerBalance(row), 0);
  const {
    balance: priorBalance,
    lastSettledPeriod,
    pendingAdjustments,
    pendingAdjustmentBalance,
  } = calculatePriorOwnerBalance({
    ownerEmail,
    period,
    propertyNames,
    propertyIds,
    contracts,
    payments,
    ownerPayments,
    propertyExpenses,
    cashMovements,
    ownerBalanceConfirmations,
  });
  const periodPayments = ownerPayments.filter((row) => (
    row.owner_email === ownerEmail && row.period_key === period
  ));
  const paidInFull = periodPayments.some((row) => row.status === "pagado");
  const totalPaid = periodPayments.reduce((sum, row) => sum + normalizeAmount(row.amount_paid), 0);
  const netBeforePayments = priorBalance + totalRent + cashAdjustments.income - totalRetainableCommission - totalExpenses
    - cashAdjustments.outflows - totalDiscountedMaintenance - totalPriorMaintenance;
  const totalLiquid = Math.max(0, netBeforePayments);
  const netBalance = netBeforePayments - totalPaid;
  const balance = paidInFull ? 0 : Math.max(0, netBalance);
  const ownerDebt = Math.max(0, -netBalance);

  return {
    ownerEmail,
    period,
    propertyNames,
    ownerContracts,
    collectedRents,
    rentsReceivedByEmporio,
    collectedRentCount: collectedRents.length,
    emporioCollectedRentCount: rentsReceivedByEmporio.length,
    totalCollectedRent,
    totalRent,
    totalCommission: totalRetainableCommission,
    totalCommissionAccrued,
    totalRetainableCommission,
    totalCommissionWaivedByRenewal,
    totalCommissionWaivedByFirstRent,
    extraordinaryIncome: cashAdjustments.income,
    extraordinaryOutflows: cashAdjustments.outflows,
    extraordinaryCommission: cashAdjustments.commission,
    extraordinaryMovements: cashAdjustments.rows,
    totalExpenses,
    totalDiscountedMaintenance,
    totalPriorMaintenance,
    priorBalance,
    priorOwnerDebt: Math.max(0, -priorBalance),
    priorOwnerCredit: Math.max(0, priorBalance),
    carryBasedOnSettledPeriod: lastSettledPeriod,
    pendingAdjustments,
    pendingAdjustmentBalance,
    confirmedOpeningBalance: ownerBalanceConfirmations.find((row) => row.owner_email === ownerEmail && row.period_key === period)?.opening_balance ?? null,
    netBeforePayments,
    totalLiquid,
    totalPaid,
    netBalance,
    balance,
    ownerDebt,
    paidInFull,
    priorPendingMaintenance,
    expenses,
    discountedMaintenance,
    unlinkedPaidPayments: periodData.payments.filter((p) => p._linkedFromPropertyName),
    unresolvedPaidPayments: periodData.unresolvedPayments,
  };
}

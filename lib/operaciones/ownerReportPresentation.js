const amount = (value) => Number(value) || 0;

// Estado legible para cobros registrados fuera del mes contable del reporte.
// La fecha de recepción sigue siendo la registrada en Caja.
const monthShortNames = ["ene.", "feb.", "mar.", "abr.", "may.", "jun.", "jul.", "ago.", "sep.", "oct.", "nov.", "dic."];
const receiptOutsidePeriodLabel = (payment) => {
  const settlementPeriod = String(payment?.owner_liquidation_period || "");
  const receivedPeriod = String(payment?.payment_date || "");
  const appliedMonth = /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(settlementPeriod)
    ? Number(settlementPeriod.slice(5, 7))
    : null;
  if (appliedMonth) return `Liquidado en ${monthShortNames[appliedMonth - 1]}`;
  const receivedMonth = /^[0-9]{4}-(0[1-9]|1[0-2])/.test(receivedPeriod)
    ? Number(receivedPeriod.slice(5, 7))
    : null;
  return receivedMonth ? `Cobrado en ${monthShortNames[receivedMonth - 1]}` : "Pagado s/fecha";
};

/**
 * Visualiza únicamente importes contables comprobados como cobrados y
 * distingue la renta contractual de la referencia histórica del catálogo.
 * No modifica ni recalcula las rentas ni el estado contable del propietario.
 */
export function getOwnerReportPropertyPresentation({
  property,
  contract,
  payment,
  collectedInPeriod = false,
  commission = 0,
}) {
  const contractRent = amount(contract?.monthly_rent);
  const hasContractualRent = Boolean(contract) && contractRent > 0;
  const rentAmount = hasContractualRent ? contractRent : amount(property?.rent_amount);
  const commissionAmount = collectedInPeriod ? amount(commission) : null;
  const netCollected = collectedInPeriod
    ? amount(payment?.amount) - amount(commission)
    : null;

  const status = !contract
    ? "Sin contrato activo"
    : !payment
      ? "Sin cargo en corte"
      : collectedInPeriod
        ? (payment?._linkedFromPropertyName && !payment.payment_date ? "Pagado s/fecha" : payment?.owner_liquidation_period && payment?.payment_date && String(payment.payment_date).slice(0,7) !== payment.owner_liquidation_period ? "Cobrado después" : "Pagado")
        : payment.status === "pagado"
          ? receiptOutsidePeriodLabel(payment)
          : payment.status === "atrasado"
            ? "Atrasado"
            : "Pendiente";

  return {
    rentAmount,
    rentSource: hasContractualRent ? "contrato" : "catalogo",
    commissionAmount,
    netCollected,
    status,
  };
}

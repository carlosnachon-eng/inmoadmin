const amount = (value) => Number(value) || 0;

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
          ? "Fuera del corte"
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

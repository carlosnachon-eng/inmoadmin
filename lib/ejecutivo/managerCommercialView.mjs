const FINANCIAL_KEYS = new Set([
  "pipeline", "metaEquipo", "cerradoNuevo", "comision", "commission",
  "estimated_commission", "commission_estimated", "commission_generated",
  "commission_paid", "total_commission", "total_liquid",
]);

export function canReadCurrentCommercialView(profile) {
  return profile?.active === true && ["admin", "gerente_ventas"].includes(profile.role_id);
}

export function isManagerCommercialSnapshot(snapshot) {
  if (snapshot?.sales_relevant !== true) return false;
  const fold = (value) => String(value || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const area = fold(snapshot.atn_area);
  const service = fold(snapshot.atn_servicio);
  return (!area || area === "ventas") && !/administr|condomin|inmoadmin/.test(service);
}

// Keep the same response shape for existing components, but never send reserved
// financial values to a non-Direction browser, including nested intervention data.
export function withoutReservedFinancials(value) {
  if (Array.isArray(value)) return value.map(withoutReservedFinancials);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !FINANCIAL_KEYS.has(key))
    .map(([key, item]) => [key, withoutReservedFinancials(item)]));
}

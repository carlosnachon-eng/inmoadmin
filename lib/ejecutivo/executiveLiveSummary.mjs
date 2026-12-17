const PENDING = "atencion_pendiente_verificada";

export function executiveLiveSummary(live, now = Date.now()) {
  if (!live?.ok || !Array.isArray(live.contacts)) return null;
  const contacts = live.contacts;
  const fresh = contacts.filter((row) => {
    const checked = Date.parse(row.checkedAt || "");
    return Number.isFinite(checked) && now >= checked && now - checked <= 2 * 60 * 60 * 1000;
  });
  const pending = fresh.filter((row) => row.status === PENDING && row.waitingSince);
  const byAdvisor = new Map();
  for (const row of fresh) {
    const key = row.assigneeId || "__unassigned";
    const current = byAdvisor.get(key) || {
      id: key,
      name: row.assigneeName || "Sin asignar",
      active: 0,
      pending: 0,
      attended: 0,
      review: 0,
      insufficient: 0,
    };
    current.active += 1;
    if (row.status === PENDING && row.waitingSince) current.pending += 1;
    else if (row.status === "resuelto") current.attended += 1;
    else if (row.status === "requiere_revision") current.review += 1;
    else current.insufficient += 1;
    byAdvisor.set(key, current);
  }
  return {
    observed: contacts.length,
    fresh: fresh.length,
    pending: pending.length,
    review: fresh.filter((row) => row.status === "requiere_revision").length,
    insufficient: fresh.filter((row) => row.status === "datos_insuficientes" || (row.status === PENDING && !row.waitingSince)).length,
    attended: fresh.filter((row) => row.status === "resuelto").length,
    oldestPending: pending.reduce((oldest, row) => !oldest || row.waitingSince < oldest ? row.waitingSince : oldest, null),
    priorities: pending.slice().sort((a, b) => String(a.waitingSince).localeCompare(String(b.waitingSince))).slice(0, 10),
    advisors: [...byAdvisor.values()].sort((a, b) => b.pending - a.pending || b.active - a.active),
  };
}

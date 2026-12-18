import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase } from "../../../lib/ejecutivo/workCenter";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const token = authHeaderToken(req);
  if (!token) return res.status(401).json({ ok: false });
  const { contactId, opportunityId, appointmentId } = req.body || {};
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(String(contactId || "")) || !UUID.test(String(opportunityId || "")) || !UUID.test(String(appointmentId || ""))) {
    return res.status(400).json({ ok: false, error: "Identificadores inválidos." });
  }
  try {
    assertSupabaseEnvironment();
    const scoped = getServerSupabase(token);
    const { data: { user }, error: authError } = await scoped.auth.getUser();
    if (authError || !user) return res.status(401).json({ ok: false });
    const admin = getAdminSupabase();
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("role_id,active").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.active || profile.role_id !== "admin") return res.status(403).json({ ok: false });
    const [oppResult, appointmentResult, snapshotResult] = await Promise.all([
      admin.from("gv_opportunities").select("id,respond_contact_id,cliente_id,propiedad_id")
        .eq("id", opportunityId).maybeSingle(),
      admin.from("citas").select("id,respond_contact_id,cliente_id,propiedad_id,source_opportunity_id")
        .eq("id", appointmentId).maybeSingle(),
      admin.from("gv_respond_contact_snapshots").select("sales_relevant,respond_conversation_status")
        .eq("respond_contact_id", String(contactId)).maybeSingle(),
    ]);
    if (oppResult.error || appointmentResult.error || snapshotResult.error) throw oppResult.error || appointmentResult.error || snapshotResult.error;
    const opp = oppResult.data;
    const cita = appointmentResult.data;
    if (!snapshotResult.data?.sales_relevant || !opp || !cita || opp.respond_contact_id !== String(contactId)
        || !opp.cliente_id || !opp.propiedad_id || cita.cliente_id !== opp.cliente_id
        || cita.propiedad_id !== opp.propiedad_id
        || (cita.respond_contact_id && cita.respond_contact_id !== String(contactId))
        || (cita.source_opportunity_id && cita.source_opportunity_id !== opp.id)) {
      return res.status(409).json({ ok: false, error: "La cita y la oportunidad no comparten cliente y propiedad confirmados." });
    }
    if (cita.source_opportunity_id === opp.id && cita.respond_contact_id === String(contactId)) {
      return res.status(200).json({ ok: true, alreadyLinked: true });
    }
    let update = admin.from("citas").update({ source_opportunity_id: opp.id, respond_contact_id: String(contactId) })
      .eq("id", cita.id).eq("cliente_id", opp.cliente_id).eq("propiedad_id", opp.propiedad_id);
    update = cita.source_opportunity_id ? update.eq("source_opportunity_id", cita.source_opportunity_id) : update.is("source_opportunity_id", null);
    update = cita.respond_contact_id ? update.eq("respond_contact_id", cita.respond_contact_id) : update.is("respond_contact_id", null);
    const { data: linked, error: updateError } = await update.select("id").maybeSingle();
    if (updateError) throw updateError;
    if (!linked) return res.status(409).json({ ok: false, error: "La cita cambió mientras se confirmaba; actualiza la vista." });
    return res.status(200).json({ ok: true, linked: true });
  } catch (error) {
    console.error("[respond-commercial-appointment-link]", error?.code || "link_error");
    return res.status(503).json({ ok: false, error: "No se vinculó la cita; revisa los datos." });
  }
}

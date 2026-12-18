import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase } from "../../../lib/ejecutivo/workCenter";
import { fetchRespondContact, readRespondMessages } from "../../../lib/ejecutivo/respondSync";
import { isCurrentLiveSnapshot } from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { chooseOpportunityEvidence, commercialLinkKey, extractRespondOpportunityContext, uniqueClientPhoneCandidate } from "../../../lib/ejecutivo/respondOpportunityContext.mjs";

export const config = { maxDuration: 60 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTACT_ID = /^[A-Za-z0-9._:-]{1,200}$/;

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const token = authHeaderToken(req);
  if (!token) return res.status(401).json({ ok: false });
  const contactId = String(req.body?.contactId || "").trim();
  const clientId = String(req.body?.clientId || "").trim();
  const nextAction = String(req.body?.nextAction || "").trim();
  const followUpAt = req.body?.followUpAt ? String(req.body.followUpAt).trim() : null;
  if (!CONTACT_ID.test(contactId) || !UUID.test(clientId) || nextAction.length < 8 || nextAction.length > 200
      || (followUpAt && (!/^\d{4}-\d{2}-\d{2}$/.test(followUpAt) || !Number.isFinite(Date.parse(`${followUpAt}T12:00:00Z`))))) {
    return res.status(400).json({ ok: false, error: "Datos de confirmación inválidos." });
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

    const { data: snapshot, error: snapshotError } = await admin.from("gv_respond_contact_snapshots")
      .select("respond_contact_id,mapped_profile_id,atn_servicio,respond_conversation_status,respond_record_active,respond_blocked,respond_last_synced_at,metadata,sales_relevant")
      .eq("respond_contact_id", contactId).maybeSingle();
    if (snapshotError) throw snapshotError;
    if (!snapshot?.sales_relevant || snapshot.respond_conversation_status !== "open" || !snapshot.respond_record_active
        || snapshot.respond_blocked || !isCurrentLiveSnapshot(snapshot)) {
      return res.status(409).json({ ok: false, error: "La conversación no tiene una lectura comercial vigente." });
    }
    const { data: advisor, error: advisorError } = await admin.from("profiles")
      .select("id,active,role_id").eq("id", snapshot.mapped_profile_id || "00000000-0000-0000-0000-000000000000").maybeSingle();
    if (advisorError) throw advisorError;
    if (!advisor?.active) return res.status(409).json({ ok: false, error: "Falta un asesor vigente para registrar la oportunidad." });

    const [contact, messageRead, clientsResult, directAppointments, directOpportunities, identityReview] = await Promise.all([
      fetchRespondContact(contactId), readRespondMessages(contactId, 1),
      admin.from("clientes").select("id,telefono,nombre").limit(1000),
      admin.from("citas").select("id,cliente_id").eq("respond_contact_id", contactId).limit(2),
      admin.from("gv_opportunities").select("id,cliente_id").eq("respond_contact_id", contactId).limit(2),
      admin.from("respond_cliente_review_links").select("cliente_id,review_status")
        .eq("respond_contact_id", contactId).maybeSingle(),
    ]);
    for (const result of [clientsResult, directAppointments, directOpportunities, identityReview]) if (result.error) throw result.error;
    if (identityReview.data?.review_status !== "confirmed" || identityReview.data.cliente_id !== clientId) {
      return res.status(409).json({ ok: false, error: "Primero confirma la identidad por separado en Mi Gerencia." });
    }
    if (String(contact.id) !== contactId || (clientsResult.data || []).length >= 1000) {
      return res.status(409).json({ ok: false, error: "Identidad o directorio no verificable." });
    }
    const candidate = uniqueClientPhoneCandidate(contact, clientsResult.data || []);
    if (candidate.status !== "telefono_exacto_unico" || candidate.client?.id !== clientId) {
      return res.status(409).json({ ok: false, error: "La coincidencia exacta ya no es única. No se vinculó nada." });
    }
    if ((directAppointments.data || []).some((item) => item.cliente_id && item.cliente_id !== clientId)) {
      return res.status(409).json({ ok: false, error: "Existe una cita vinculada a otro cliente; requiere revisión." });
    }
    if ((directOpportunities.data || []).length) {
      const existing = directOpportunities.data[0];
      return res.status(existing.cliente_id === clientId ? 200 : 409).json({ ok: existing.cliente_id === clientId,
        alreadyLinked: existing.cliente_id === clientId, opportunityId: existing.cliente_id === clientId ? existing.id : null,
        error: existing.cliente_id === clientId ? null : "El contacto ya está vinculado a otra oportunidad." });
    }
    const context = extractRespondOpportunityContext(messageRead.messages);
    const code = context.propertyCode;
    const { data: property, error: propertyError } = code
      ? await admin.from("propiedades").select("id,public_id,titulo,status,operacion").eq("public_id", code).eq("status", "published").maybeSingle()
      : { data: null, error: null };
    if (propertyError) throw propertyError;
    const evidence = chooseOpportunityEvidence({ snapshot, context, property });
    if (!["compra", "renta"].includes(evidence.intent?.value)) {
      return res.status(409).json({ ok: false, error: "No hay intención comercial suficiente para abrir la oportunidad." });
    }
    const { data: otherOpportunities, error: duplicateError } = await admin.from("gv_opportunities")
      .select("id,propiedad_id,stage").eq("cliente_id", clientId)
      .in("stage", ["lead", "contactado", "cita_agendada", "cita_calificada", "oferta", "apartado", "contrato_firma", "pausado"]).limit(10);
    if (duplicateError) throw duplicateError;
    if ((otherOpportunities || []).length) {
      return res.status(409).json({ ok: false, error: "El cliente ya tiene oportunidades activas; revisa y vincula una existente antes de crear otra." });
    }
    const { data: created, error: createError } = await admin.from("gv_opportunities").insert({
      title: `${evidence.intent.value === "compra" ? "Compra" : "Renta"} · ${property?.public_id || "inmueble por definir"}`,
      cliente_id: clientId, propiedad_id: property?.id || null, asesor_id: advisor.id,
      stage: "lead", operation_type: "nueva", source: "respond_io", source_external_id: commercialLinkKey(clientId, property?.id),
      respond_contact_id: contactId, next_action: nextAction,
      next_action_at: followUpAt ? new Date(`${followUpAt}T12:00:00-06:00`).toISOString() : null,
      respond_metadata: { identity_link: "human_confirmed_exact_phone", interest_intent: evidence.intent.value,
        interest_source: evidence.intent.source, confirmed_at: new Date().toISOString() },
      created_by: user.id, updated_by: user.id,
    }).select("id").single();
    if (createError?.code === "23505") return res.status(409).json({ ok: false, error: "La relación ya fue registrada; actualiza Mi Gerencia." });
    if (createError) throw createError;
    return res.status(201).json({ ok: true, opportunityId: created.id, identityLinkUnchanged: true });
  } catch (error) {
    console.error("[respond-commercial-link]", error?.code || "link_error");
    return res.status(503).json({ ok: false, error: "No se confirmó la relación; vuelve a revisar los datos." });
  }
}

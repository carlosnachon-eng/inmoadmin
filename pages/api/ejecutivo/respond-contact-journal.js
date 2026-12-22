import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase } from "../../../lib/ejecutivo/workCenter";
import { canReadCurrentCommercialView, withoutReservedFinancials } from "../../../lib/ejecutivo/managerCommercialView.mjs";
import { eligibleCommercialContact, readableCommercialHistory, currentRespondContactMatches, parseJournalInput, validContactId } from "../../../lib/ejecutivo/commercialContactJournal.mjs";
import { isCurrentLiveSnapshot } from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { fetchRespondContact } from "../../../lib/ejecutivo/respondSync";

const SNAPSHOT_COLUMNS = "respond_contact_id,respond_assignee_id,mapped_profile_id,respond_conversation_status,respond_record_active,respond_blocked,sales_relevant,atn_area,atn_servicio,respond_last_synced_at,metadata";

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ ok: false });
  const token = authHeaderToken(req);
  if (!token) return res.status(401).json({ ok: false });
  const contactId = String(req.method === "GET" ? req.query.contactId || "" : req.body?.contactId || "");
  if (!validContactId(contactId)) return res.status(400).json({ ok: false, error: "Contact ID inválido." });

  try {
    assertSupabaseEnvironment();
    const scoped = getServerSupabase(token);
    const { data: { user }, error: authError } = await scoped.auth.getUser();
    if (authError || !user) return res.status(401).json({ ok: false });
    const admin = getAdminSupabase();
    const { data: actor, error: actorError } = await admin.from("profiles")
      .select("id,role_id,active").eq("id", user.id).maybeSingle();
    if (actorError) throw actorError;
    if (!canReadCurrentCommercialView(actor)) return res.status(403).json({ ok: false });

    const { data: contact, error: contactError } = await admin.from("gv_respond_contact_snapshots")
      .select(SNAPSHOT_COLUMNS).eq("respond_contact_id", contactId).maybeSingle();
    if (contactError) throw contactError;
    const canWriteNote = eligibleCommercialContact(contact);
    if (req.method === "POST" ? !canWriteNote : !readableCommercialHistory(contact)) {
      return res.status(403).json({ ok: false, error: "Contacto fuera del alcance comercial autorizado." });
    }

    res.setHeader("Cache-Control", "private, no-store");
    if (req.method === "POST") {
      const input = parseJournalInput(req.body);
      if (input.error) return res.status(400).json({ ok: false, error: input.error });
      if (!isCurrentLiveSnapshot(contact)) return res.status(409).json({ ok: false,
        error: "La lectura del contacto está desactualizada; espera la siguiente actualización para registrar acciones." });
      const currentRespond = await fetchRespondContact(contactId);
      if (!currentRespondContactMatches(contact, currentRespond)) return res.status(409).json({ ok: false,
        error: "La conversación o su responsable cambió; espera la siguiente actualización antes de registrar acciones." });
      if (input.kind === "note") {
        const { data, error } = await admin.from("gv_commercial_contact_notes").insert({
          respond_contact_id: contactId,
          advisor_profile_id: contact.mapped_profile_id,
          actor_profile_id: actor.id,
          observation: input.observation,
          agreed_action: input.agreedAction || null,
          review_on: input.reviewOn,
          context: { source: "mi_gerencia", source_synced_at: contact.respond_last_synced_at,
            conversation_status: contact.respond_conversation_status },
        }).select("id,created_at").single();
        if (error) throw error;
        return res.status(201).json({ ok: true, kind: "note", id: data.id, createdAt: data.created_at });
      }
      if (!contact.mapped_profile_id) return res.status(409).json({ ok: false, error: "No hay asesor verificado; registra una nota ordinaria." });
      const { data: advisor, error: advisorError } = await admin.from("profiles")
        .select("id,role_id,active").eq("id", contact.mapped_profile_id).maybeSingle();
      if (advisorError) throw advisorError;
      if (!advisor?.active || advisor.role_id !== "asesor") return res.status(409).json({ ok: false, error: "El responsable no es un asesor vigente; registra una nota ordinaria." });
      const { data, error } = await admin.rpc("create_respond_management_intervention", {
        p_actor_profile_id: actor.id,
        p_contact_id: contactId,
        p_advisor_profile_id: advisor.id,
        p_reason: input.observation,
        p_agreed_action: input.agreedAction,
        p_review_on: input.reviewOn,
        p_notes: input.observation,
      });
      if (error?.code === "42501") return res.status(403).json({ ok: false, error: "Intervención fuera del alcance autorizado." });
      if (error) throw error;
      return res.status(200).json({ ok: true, kind: "intervention", duplicate: data?.duplicate === true,
        id: data?.intervention?.id || null });
    }

    const [notesResult, interventionsResult] = await Promise.all([
      admin.from("gv_commercial_contact_notes")
        .select("id,advisor_profile_id,actor_profile_id,observation,agreed_action,review_on,created_at")
        .eq("respond_contact_id", contactId).order("created_at", { ascending: false }).limit(50),
      admin.from("gv_management_interventions")
        .select("id,advisor_profile_id,actor_profile_id,reason,agreed_action,review_on,status,notes,created_at")
        .eq("scope", "ventas").eq("indicators->>respondContactId", contactId)
        .order("created_at", { ascending: false }).limit(50),
    ]);
    if (notesResult.error || interventionsResult.error) throw notesResult.error || interventionsResult.error;
    const interventions = interventionsResult.data || [];
    const ids = interventions.map((row) => row.id);
    const eventColumns = actor.role_id === "admin"
      ? "id,intervention_id,actor_profile_id,event_type,new_status,review_on,notes,created_at"
      : "id,intervention_id,actor_profile_id,event_type,new_status,review_on,created_at";
    const eventsResult = ids.length ? await admin.from("gv_management_intervention_events")
      .select(eventColumns)
      .in("intervention_id", ids).order("created_at", { ascending: false }).limit(100) : { data: [], error: null };
    if (eventsResult.error) throw eventsResult.error;
    const actorIds = [...new Set([contact.mapped_profile_id, ...(notesResult.data || []).map((row) => row.actor_profile_id),
      ...interventions.map((row) => row.actor_profile_id), ...(eventsResult.data || []).map((row) => row.actor_profile_id)].filter(Boolean))];
    const profilesResult = actorIds.length ? await admin.from("profiles").select("id,full_name,email,role_id,active").in("id", actorIds)
      : { data: [], error: null };
    if (profilesResult.error) throw profilesResult.error;
    const authors = Object.fromEntries((profilesResult.data || []).map((row) => [row.id, row.full_name || row.email || "Usuario"]));
    const advisor = (profilesResult.data || []).find((row) => row.id === contact.mapped_profile_id);
    const result = { ok: true, contactId, contact: {
      contactId, contactName: contact.metadata?.contact_name || null,
      assigneeName: advisor?.full_name || "Responsable no verificado",
      conversationStatus: contact.respond_conversation_status || "desconocido",
      canWriteNote, canIntervene: canWriteNote && isCurrentLiveSnapshot(contact)
        && advisor?.active === true && advisor?.role_id === "asesor",
    }, notes: notesResult.data || [], interventions,
      events: eventsResult.data || [], authors };
    return res.status(200).json(actor.role_id === "admin" ? result : withoutReservedFinancials(result));
  } catch (error) {
    console.error("[respond-contact-journal]", error?.code || "read_write_error");
    return res.status(503).json({ ok: false, error: "El registro comercial no está disponible." });
  }
}

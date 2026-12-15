import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase, respondInboxLink } from "../../../lib/ejecutivo/workCenter";
import { buildRespondSnapshot, fetchRespondContact, readRespondMessages } from "../../../lib/ejecutivo/respondSync";
import { fiveContactPilotEnabled, readFiveContacts } from "../../../lib/ejecutivo/respondFiveContactPilot.mjs";

const CACHE_MS = 5 * 60_000;
export const config = { maxDuration: 60 };
let cached = null;
let inFlight = null;

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ ok: false });
  if (!fiveContactPilotEnabled()) return res.status(404).json({ ok: false, error: "Lectura directa no habilitada." });
  const token = authHeaderToken(req);
  if (!token) return res.status(401).json({ ok: false, error: "Sesión requerida." });
  try {
    assertSupabaseEnvironment();
    const scoped = getServerSupabase(token);
    const { data: { user }, error: authError } = await scoped.auth.getUser();
    if (authError || !user) return res.status(401).json({ ok: false, error: "Sesión inválida." });
    const admin = getAdminSupabase();
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("id, role_id, active").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.active || profile.role_id !== "admin") {
      return res.status(403).json({ ok: false, error: "Sólo Dirección puede consultar este piloto." });
    }
    res.setHeader("Cache-Control", "private, no-store");
    if (!cached || Date.now() - cached.at >= CACHE_MS) {
      if (!inFlight) inFlight = (async () => {
        const { data: profiles, error } = await admin.from("profiles")
          .select("id, email, full_name, role_id, active").eq("active", true);
        if (error) throw error;
        const contacts = await readFiveContacts({
          fetchContact: fetchRespondContact,
          readMessages: readRespondMessages,
          buildSnapshot: buildRespondSnapshot,
          profiles: profiles || [],
        });
        if (contacts.every((contact) => !contact.checkedAt)) throw new Error("all_respond_reads_failed");
        cached = { at: Date.now(), contacts };
      })().finally(() => { inFlight = null; });
      await inFlight;
    }
    return res.status(200).json({
      ok: true,
      mode: "lectura_get_cinco_contactos",
      checkedAt: new Date(cached.at).toISOString(),
      contacts: cached.contacts.map((contact) => ({ ...contact, respondDeepLink: respondInboxLink(contact.contactId) })),
    });
  } catch {
    return res.status(503).json({ ok: false, error: "No fue posible leer Respond.io; ningún contacto se considera actualizado." });
  }
}

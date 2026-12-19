// An opt-in, Dirección-only observation pilot. Read-only in both Respond.io
// and Supabase; no changes to the existing sync cron or sales worker.
import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase } from "../../../lib/ejecutivo/workCenter";
import { readRespondMessages, latestRespondRelevantMessage } from "../../../lib/ejecutivo/respondSync";
import { LIVE_MODE, isCurrentLiveSnapshot } from "../../../lib/ejecutivo/respondCommercialLive.mjs";
import { observeCommercialDemand, matchCommercialDemand } from "../../../lib/ejecutivo/commercialDemandObservation.mjs";

import { buildCommercialReconnect, respondConversationUrl } from "../../../lib/ejecutivo/commercialReconnect.mjs";

export const config = { maxDuration: 180 };
const PAGE = 10;
const INVENTORY_LIMIT = 1000;
const CONTACT_COLUMNS = "respond_contact_id,respond_last_inbound_at,respond_last_outbound_at,respond_last_synced_at,respond_conversation_status,respond_record_active,respond_blocked,sales_relevant,metadata";
const PROPERTY_COLUMNS = "public_id,titulo,tipo,operacion,precio,moneda,recamaras,estacionamientos,ciudad,colonia,status,amueblado,creditos_aceptados,descripcion,fecha_disponibilidad";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") return res.status(405).json({ ok: false });
  if (process.env.COMMERCIAL_DEMAND_OBSERVATION_PILOT_ENABLED !== "true" ||
      process.env.SUPABASE_ENVIRONMENT !== "dev" || !["preview","development"].includes(process.env.VERCEL_ENV)) return res.status(404).json({ ok: false });
  const token = authHeaderToken(req);
  if (!token) return res.status(401).json({ ok: false });
  const page = typeof req.query?.page === "undefined" ? 0 : Number(req.query.page);
  if (!Number.isInteger(page) || page < 0 || page > 25) return res.status(400).json({ ok: false });
  try {
    assertSupabaseEnvironment();
    const { data: { user }, error: authError } = await getServerSupabase(token).auth.getUser();
    if (authError || !user) return res.status(401).json({ ok: false });
    const admin = getAdminSupabase();
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("role_id,active").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (profile?.active !== true || profile.role_id !== "admin") return res.status(403).json({ ok: false });
    const now = Date.now();
    const cutoff = new Date(now - 30 * 86400000).toISOString();
    const { data: contacts, error: contactError, count } = await admin.from("gv_respond_contact_snapshots")
      .select(CONTACT_COLUMNS, { count:"exact" })
      .contains("metadata",{ sync_mode: LIVE_MODE })
      .eq("sales_relevant",true).eq("respond_record_active",true).eq("respond_blocked",false)
      .eq("respond_conversation_status","open").gte("respond_last_inbound_at",cutoff)
      .order("respond_last_inbound_at",{ascending:false}).order("respond_contact_id",{ascending:true})
      .range(page*PAGE,page*PAGE+PAGE-1);
    if (contactError) throw contactError;
    const { data: properties, error: propertyError, count: inventoryCount } = await admin.from("propiedades")
      .select(PROPERTY_COLUMNS,{count:"exact"}).eq("status","published")
      .order("public_id",{ascending:true}).limit(INVENTORY_LIMIT);
    if (propertyError) throw propertyError;
    const inventoryComplete = Number.isInteger(inventoryCount) && inventoryCount === (properties || []).length;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone:"America/Mexico_City", year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date(now));
    const observed = [];
    // First page only: report partial coverage, never infer that history is complete.
    for (const contact of contacts || []) {
      if (!isCurrentLiveSnapshot(contact, now)) {
        observed.push({ contactId:contact.respond_contact_id, status:"stale_snapshot" }); continue;
      }
      try {
        const { messages, pagesRead } = await readRespondMessages(contact.respond_contact_id,1);
        const demand = observeCommercialDemand(messages,{now});
        const matching = matchCommercialDemand(demand,properties,{today,inventoryComplete});
        const latest = latestRespondRelevantMessage(messages);
        const reconnect = buildCommercialReconnect({demand,matching,messages,latest,now,
          snapshotAt:contact.respond_last_synced_at,snapshotLastInbound:contact.respond_last_inbound_at,
          snapshotLastOutbound:contact.respond_last_outbound_at});
        const conversationUrl = respondConversationUrl(process.env.COMMERCIAL_DEMAND_RESPOND_WORKSPACE_ID,contact.respond_contact_id);
        observed.push({ contactId:contact.respond_contact_id, status:"observed_partial_history",
          contactName: typeof contact.metadata?.contact_name === "string" ? contact.metadata.contact_name.slice(0,100) : null,
          conversationUrl, pagesRead, demand, matching, reconnect, snapshotAt:contact.respond_last_synced_at });
      } catch {
        observed.push({ contactId:contact.respond_contact_id, status:"read_unavailable" });
      }
    }
    return res.status(200).json({ ok:true, mode:"read_only_partial_observation", readAt:new Date(now).toISOString(),
      page, pageSize:PAGE, eligibleCount:count, inventoryCount, inventoryComplete, contacts:observed });
  } catch {
    // No provider content, credentials or potentially identifying errors in logs.
    return res.status(503).json({ ok:false, error:"Observación no disponible; no equivale a falta de demanda." });
  }
}

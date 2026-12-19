import { assertSupabaseEnvironment, authHeaderToken, getAdminSupabase, getServerSupabase } from "../../../lib/ejecutivo/workCenter";
import { buildCommercialDemandSummary } from "../../../lib/ejecutivo/commercialDemandSnapshot.mjs";
import { LIVE_MODE } from "../../../lib/ejecutivo/respondCommercialLive.mjs";

const PAGE=500, MAX_CONTACTS=5000, MAX_INVENTORY=2000;
const SNAPSHOT_COLUMNS="respond_contact_id,respond_record_active,respond_blocked,sales_relevant,respond_conversation_status,respond_last_inbound_at,respond_last_outbound_at,respond_last_synced_at,metadata";
const PROPERTY_COLUMNS="public_id,titulo,tipo,operacion,precio,moneda,recamaras,estacionamientos,ciudad,colonia,status,amueblado,creditos_aceptados,descripcion,fecha_disponibilidad,mascotas_permitidas";

async function scan(base,key,max) {
  let rows=[],cursor=null;
  // Keyset pagination, bounded; never mistake truncation for absence.
  for(let i=0;i<=max/PAGE;i++) {
    let query=base().order(key,{ascending:true}).limit(PAGE);
    if(cursor!==null) query=query.gt(key,cursor);
    const {data,error}=await query;
    if(error) throw error;
    const page=data||[];
    if(!page.length) return {rows,complete:true};
    if(rows.length+page.length>max) return {rows:rows.concat(page).slice(0,max),complete:false};
    rows=rows.concat(page);
    if(page.length<PAGE) return {rows,complete:true};
    const next=page.at(-1)?.[key];
    if(!next || next===cursor) return {rows,complete:false};
    cursor=next;
  }
  return {rows,complete:false};
}

export default async function handler(req,res){
  res.setHeader("Cache-Control","private, no-store");
  if(req.method!=="GET") return res.status(405).json({ok:false});
  if(process.env.COMMERCIAL_DEMAND_CAPTURE_ENABLED!=="true") return res.status(404).json({ok:false});
  const token=authHeaderToken(req);
  if(!token) return res.status(401).json({ok:false});
  try {
    assertSupabaseEnvironment();
    const {data:{user},error:authError}=await getServerSupabase(token).auth.getUser();
    if(authError||!user) return res.status(401).json({ok:false});
    const admin=getAdminSupabase();
    const {data:profile,error:profileError}=await admin.from("profiles").select("role_id,active").eq("id",user.id).maybeSingle();
    if(profileError) throw profileError;
    // Direction only; do not expose identities through manager endpoint.
    if(profile?.active!==true || profile.role_id!=="admin") return res.status(403).json({ok:false});
    const now=Date.now(), cutoff=new Date(now-30*86400000).toISOString();
    const [contacts,inventory]=await Promise.all([
      scan(()=>admin.from("gv_respond_contact_snapshots").select(SNAPSHOT_COLUMNS)
        .contains("metadata",{sync_mode:LIVE_MODE}).eq("sales_relevant",true).eq("respond_record_active",true)
        .eq("respond_blocked",false).eq("respond_conversation_status","open").gte("respond_last_inbound_at",cutoff),
        "respond_contact_id",MAX_CONTACTS),
      scan(()=>admin.from("propiedades").select("id,"+PROPERTY_COLUMNS).eq("status","published").eq("estado","Puebla"),"id",MAX_INVENTORY),
    ]);
    const today=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Mexico_City",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(now));
    const summary=buildCommercialDemandSummary(contacts.rows,inventory.rows,{
      now,today,inventoryComplete:inventory.complete,contactScanComplete:contacts.complete,
      workspaceId:process.env.COMMERCIAL_DEMAND_RESPOND_WORKSPACE_ID || process.env.RESPOND_IO_WORKSPACE_ID,
    });
    return res.status(200).json({ok:true,...summary});
  } catch {
    return res.status(503).json({ok:false,error:"No se pudo consultar la demanda. No equivale a falta de oportunidades."});
  }
}

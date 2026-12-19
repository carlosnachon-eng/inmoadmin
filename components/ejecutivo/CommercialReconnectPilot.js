import { useEffect, useRef, useState } from "react";

const labels = {
  visit:"Coordinar visita", published_option:"Compartir opción", reconnect:"Retomar búsqueda",
  clarify:"Confirmar criterios", review:"Revisión del asesor",
};
const reasons = {
  inbound_visit_request:"El cliente pidió una visita.",
  compatible_unshared_listing:"Coincidencia publicada que no aparece compartida en los mensajes leídos.",
  outbound_older_than_one_day:"Última respuesta enviada hace más de 24 horas.",
  criteria_need_confirmation:"Faltan criterios actuales o necesitan confirmación.",
  no_new_verified_option:"No se verificó una nueva opción compatible en la muestra.",
};
const rank = {visit:0,published_option:1,reconnect:2,clarify:3,review:4};
const box = {border:"1px solid #e5e7eb",borderRadius:16,background:"#fff",padding:18,marginBottom:16};
const button = {border:"1px solid #cbd5e1",borderRadius:9,padding:"8px 12px",fontWeight:700,background:"#fff",color:"#16304a",cursor:"pointer",fontSize:13,textDecoration:"none"};
const muted = {fontSize:13,color:"#64748b",lineHeight:1.45};
const fmt = new Intl.DateTimeFormat("es-MX",{timeZone:"America/Mexico_City",dateStyle:"short",timeStyle:"short"});

export default function CommercialReconnectPilot({ accessToken }) {
  const [data,setData]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [feedback,setFeedback]=useState({});
  const controller=useRef(null);
  useEffect(()=>{
    return ()=>{controller.current?.abort();};
  },[]);
  async function load(page) {
    if (!accessToken || busy) return;
    controller.current?.abort();
    const abort=new AbortController();
    controller.current=abort;
    setBusy(true); setData(null); setError(""); setFeedback({});
    try {
      const res=await fetch(`/api/ejecutivo/commercial-demand-observation?page=${page}`,{
        headers:{Authorization:`Bearer ${accessToken}`},cache:"no-store",signal:abort.signal,
      });
      if (!res.ok) throw new Error(res.status===404?"Piloto deshabilitado o fuera del entorno DEV.":"No fue posible leer las conversaciones autorizadas.");
      const json=await res.json();
      if (json.ok!==true || !Array.isArray(json.contacts)) throw new Error("Lectura no disponible.");
      if (!abort.signal.aborted) setData(json);
    } catch(e) {
      if (!abort.signal.aborted) setError(e?.message || "Lectura no disponible.");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  async function copy(row) {
    const id=row.contactId;
    if (!data?.readAt || Date.now()-Date.parse(data.readAt)>5*60*1000) {
      setFeedback(s=>({...s,[id]:"Lectura antigua: actualiza y abre la conversación antes de enviar."}));return;
    }
    try {
      await navigator.clipboard.writeText(row.reconnect.draft);
      setFeedback(s=>({...s,[id]:"Copiado. Revisa el chat antes de enviar."}));
    } catch {
      setFeedback(s=>({...s,[id]:"No se pudo copiar automáticamente. Selecciona y copia el texto."}));
    }
  }
  const candidates=(data?.contacts || []).filter(r=>r.reconnect?.draft).sort((a,b)=>(rank[a.reconnect.kind]??9)-(rank[b.reconnect.kind]??9));
  return <section style={box} aria-labelledby="commercial-reconnect-heading">
    <header style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:12,flexWrap:"wrap"}}>
      <div>
        <h2 id="commercial-reconnect-heading" style={{margin:"0 0 6px",fontSize:21,color:"#142b45"}}>Reconexión comercial</h2>
        <p style={{...muted,margin:0,maxWidth:600}}>Piloto DEV de solo lectura · Solicitudes recientes, coincidencias publicadas y borradores para copiar. No envía mensajes ni cambia responsables.</p>
      </div>
      <button type="button" style={{...button,background:"#142b45",color:"#fff"}} disabled={busy||!accessToken} onClick={()=>load(data?.page??0)}>{busy?"Leyendo conversaciones…":data?"Actualizar muestra":"Buscar oportunidades"}</button>
    </header>
    {busy && <p role="status" style={muted}>Leyendo hasta diez conversaciones; no se ejecuta ningún envío.</p>}
    {error && <p role="alert" style={{color:"#991b1b"}}>{error}</p>}
    {data && <>
      <p style={muted}>Lectura: {fmt.format(new Date(data.readAt))} · {data.contacts.length} revisadas de {data.eligibleCount??"total no confirmado"} elegibles · {candidates.length} borradores en esta muestra. No representa toda la cartera. Revisa el chat, horarios, disponibilidad y las reglas del canal antes de enviar.</p>
      {!candidates.length && <p style={muted}>No hay borradores verificables en esta página; eso no significa que no existan oportunidades.</p>}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,300px),1fr))",gap:12}}>
        {candidates.map(row=><article key={row.contactId} style={{border:"1px solid #dbe2eb",borderRadius:12,padding:14,minWidth:0}}>
          <div style={{display:"flex",gap:8,alignItems:"baseline",flexWrap:"wrap"}}>
            <strong style={{color:"#142b45",overflowWrap:"anywhere"}}>{row.contactName||`Contacto ${row.contactId}`}</strong>
            <span style={{fontSize:12,borderRadius:7,padding:"3px 6px",color:row.reconnect.kind==="visit"?"#166534":"#334155",background:row.reconnect.kind==="visit"?"#dcfce7":"#f1f5f9"}}>{labels[row.reconnect.kind]||"Revisar"}</span>
          </div>
          <p style={muted}>{reasons[row.reconnect.reason]||"Revisión manual necesaria."}</p>
          <textarea aria-label={`Borrador para ${row.contactName||row.contactId}`} readOnly value={row.reconnect.draft} rows={6} style={{width:"100%",boxSizing:"border-box",border:"1px solid #dbe2eb",borderRadius:9,padding:10,resize:"vertical",fontFamily:"inherit",fontSize:14,lineHeight:1.5,color:"#142b45",background:"#f8fafc"}}/>
          <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:8}}>
            <button type="button" style={button} onClick={()=>copy(row)}>Copiar mensaje</button>
            {row.conversationUrl && <a style={button} href={row.conversationUrl} target="_blank" rel="noopener noreferrer">Abrir Respond.io ↗</a>}
          </div>
          {!row.conversationUrl && <p style={muted}>Enlace directo no configurado; busca el contacto en Respond.io antes de usar el borrador.</p>}
          {feedback[row.contactId] && <p role="status" style={muted}>{feedback[row.contactId]}</p>}
        </article>)}
      </div>
      <nav aria-label="Páginas de oportunidades" style={{display:"flex",gap:8,alignItems:"center",marginTop:12,flexWrap:"wrap"}}>
        <button type="button" style={button} disabled={busy||data.page===0} onClick={()=>load(data.page-1)}>Anterior</button>
        <span style={muted}>Página {data.page+1}</span>
        <button type="button" style={button} disabled={busy||data.page>=25||data.contacts.length<data.pageSize||(Number.isInteger(data.eligibleCount)&&(data.page+1)*data.pageSize>=data.eligibleCount)} onClick={()=>load(data.page+1)}>Siguiente</button>
      </nav>
    </>}
  </section>;
}

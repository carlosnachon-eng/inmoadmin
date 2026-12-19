import {useCallback,useEffect,useState} from "react";

const formatDate=new Intl.DateTimeFormat("es-MX",{timeZone:"America/Mexico_City",dateStyle:"short",timeStyle:"short"});
const money=n=>new Intl.NumberFormat("es-MX",{style:"currency",currency:"MXN",maximumFractionDigits:0}).format(n);
const types={house:"Casa",apartment:"Departamento",loft:"Loft"};
const actionNames={visit:"Confirmar visita",option:"Compartir opción",reconnect:"Retomar búsqueda",clarify:"Confirmar criterios"};
const section={border:"1px solid #dbe2eb",borderRadius:16,background:"#fff",padding:18,marginBottom:16};
const muted={fontSize:13,color:"#52647b",lineHeight:1.45};
const button={background:"#fff",color:"#142b45",border:"1px solid #bac7d5",borderRadius:8,padding:"8px 12px",fontWeight:700,cursor:"pointer",textDecoration:"none",fontSize:13};
export default function CommercialDemandDashboard({accessToken}){
  const [data,setData]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[feedback,setFeedback]=useState("");
  const load=useCallback(async(signal)=>{
    if(!accessToken) return;
    setBusy(true);setError("");setFeedback("");
    try{
      const response=await fetch("/api/ejecutivo/commercial-demand-summary",{headers:{Authorization:`Bearer ${accessToken}`},cache:"no-store",signal});
      if(response.status===404){setData(null);setError("Captura de demanda aún deshabilitada.");return;}
      const d=await response.json();
      if(!response.ok||!d.ok) throw new Error("No se pudo consultar la observación comercial.");
      if(!signal?.aborted) setData(d);
    }catch(e){if(!signal?.aborted){setData(null);setError(e.message);}}
    finally{if(!signal?.aborted)setBusy(false);}
  },[accessToken]);
  useEffect(()=>{const controller=new AbortController();load(controller.signal);return()=>controller.abort();},[load]);
  async function copy(row){
    if(!data?.readAt||Date.now()-Date.parse(data.readAt)>5*60000){
      setFeedback("Actualiza la vista y abre la conversación antes de copiar.");return;
    }
    try{await navigator.clipboard.writeText(row.draft.text);setFeedback("Copiado. Abre el chat y confirma que sigue vigente antes de enviar.");}
    catch{setFeedback("No se pudo copiar automáticamente; selecciona el texto.");}
  }
  return <section style={section} aria-labelledby="commercial-demand-heading">
    <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
      <div><h2 id="commercial-demand-heading" style={{margin:"0 0 6px",color:"#142b45"}}>Demanda y reconexión comercial</h2>
      <p style={{...muted,margin:0}}>Observaciones de mensajes recientes ya sincronizados. Sin envíos ni cambios en los clientes.</p></div>
      <button type="button" style={button} disabled={busy||!accessToken} onClick={()=>load()}>{busy?"Consultando…":"Actualizar"}</button>
    </header>
    {error&&<p role="status" style={muted}>{error}</p>}
    {data&&<>
      <p style={muted}>Hasta 30 días de actividad, conversaciones abiertas y lectura de hasta 2 horas de antigüedad. Se analiza una página reciente por conversación y el catálogo de Puebla. No representa todo Respond.io.</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(135px,1fr))",gap:8,margin:"14px 0"}}>
        {[[data.counts.examined,"Contactos en alcance"],[data.counts.observed,"Con observación vigente"],[data.counts.withBudget,"Con presupuesto observado"],[data.counts.compatible,"Con coincidencia publicada"],[data.counts.noMatch,"Sin coincidencia en catálogo"],[data.counts.drafts,"Borradores disponibles"]].map(([n,label])=><div key={label} style={{padding:12,borderRadius:10,background:"#f1f5f9"}}><strong style={{fontSize:22,color:"#142b45"}}>{n}</strong><div style={muted}>{label}</div></div>)}
      </div>
      <p style={muted}>Consulta: {formatDate.format(new Date(data.readAt))}. {data.counts.current-data.counts.observed} contactos vigentes sin observación. {!data.contactScanComplete?"Lectura de contactos truncada. ":""}{!data.inventoryComplete?"Inventario incompleto: no se declara falta de oferta.":""} Los criterios son declaraciones, no compradores calificados ni disponibilidad garantizada.</p>
      {data.gaps.length>0&&<div><h3>Producto por captar</h3><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",textAlign:"left",fontSize:14}}><thead><tr>{["Operación","Producto","Zona declarada","Límite","Contactos"].map(s=><th key={s} style={{padding:8,borderBottom:"1px solid #dbe2eb"}}>{s}</th>)}</tr></thead><tbody>{data.gaps.map(g=><tr key={JSON.stringify(g)}>{[g.operation==="sale"?"Venta":"Renta",g.types.map(t=>types[t]).join(" / "),g.zones.join(" / "),g.priceBand,g.contacts].map((x,i)=><td key={i} style={{padding:8,borderBottom:"1px solid #e5e7eb"}}>{x}</td>)}</tr>)}</tbody></table></div></div>}
      <h3>Oportunidades para revisar</h3>
      <p style={muted}>Mostrando {data.rows.length} de {data.totalRows} señales útiles. Revisa la conversación, ventanas del canal, permisos y disponibilidad antes de contactar. Los borradores no se envían.</p>
      {feedback&&<p role="status" style={{color:"#166534"}}>{feedback}</p>}
      {!data.rows.length&&<p style={muted}>Todavía no hay suficientes señales vigentes; no significa que no existan oportunidades.</p>}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,300px),1fr))",gap:12}}>
        {data.rows.map(row=><article key={row.contactId} style={{border:"1px solid #dbe2eb",borderRadius:12,padding:14,minWidth:0}}>
          <strong>{row.contactName||`Contacto ${row.contactId}`}</strong>
          <p style={muted}>{row.operation==="sale"?"Compra":row.operation==="rental"?"Renta":"Visita"} · {row.types.map(t=>types[t]).join(" / ")||"Tipo por confirmar"} · {row.zones.join(" / ")||"Zona por confirmar"}</p>
          {row.budgets.length>0&&<p style={muted}>Hasta {row.budgets.map(x=>money(x.max)).join(" / ")}</p>}
          {row.draft&&<><strong>{actionNames[row.draft.kind]}</strong><p style={{...muted,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{row.draft.text}</p></>}
          {!row.draft&&<p>Buscar producto compatible; no hay borrador seguro.</p>}
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            {row.draft&&<button type="button" style={button} onClick={()=>copy(row)}>Copiar borrador</button>}
            {row.conversationUrl&&<a style={button} href={row.conversationUrl} target="_blank" rel="noreferrer">Abrir Respond.io</a>}
          </div>
        </article>)}
      </div>
    </>}
  </section>;
}

import test from "node:test";
import assert from "node:assert/strict";
import {commercialObservation,buildCommercialDemandSummary,OBSERVATION_KEY} from "../lib/ejecutivo/commercialDemandSnapshot.mjs";
const now=Date.parse("2026-12-19T14:30:00Z");
const at=new Date(now-60000).toISOString(), synced=new Date(now-30000).toISOString();
const input={direction:"incoming",timestamp:at,messageId:"test-message",text:"Busco casa en venta en Momoxpan, presupuesto máximo 2.2 millones"};
const base={respond_contact_id:"123",sales_relevant:true,respond_blocked:false,respond_record_active:true,respond_conversation_status:"open",respond_last_synced_at:synced,respond_last_inbound_at:at,metadata:{sync_mode:"direct_poll_live",contact_name:"Ejemplo"}};
const listing={public_id:"EMP-FICTICIO",titulo:"Casa Momoxpan",tipo:"Casa",operacion:"sale",precio:2100000,moneda:"MXN",recamaras:3,estado:"Puebla",ciudad:"San Pedro Cholula",colonia:"Momoxpan",status:"published"};
const params={now,today:"2026-12-19",inventoryComplete:true,contactScanComplete:true,workspaceId:"987"};
function observed(messages=[input],s=base,latest={direction:"incoming",timestamp:at,message:messages.at(-1)}){
  const obs=commercialObservation(s,messages,latest,now);
  return {...s,metadata:{...s.metadata,[OBSERVATION_KEY]:obs}};
}
test("capture uses actual inbound, no raw text, no modification of canonical budgets",()=>{
  const row=observed();const x=row.metadata[OBSERVATION_KEY];
  assert.equal(x.demand.budgets[0].max,2200000);
  assert.equal(row.ven_presupuesto_compra,undefined);
  assert.ok(!JSON.stringify(x).includes(input.text));
  assert.equal(x.demand.evidence.budgets[0].messageId,"test-message");
});
test("live database timestamp formats are compared by instant, matches and manual draft",()=>{
  const row=observed();row.respond_last_synced_at=synced.replace("Z","+00:00");
  const r=buildCommercialDemandSummary([row],[listing],params);
  assert.equal(r.counts.compatible,1);
  assert.equal(r.rows[0].draft.kind,"option");
  assert.match(r.rows[0].draft.text,/EMP-FICTICIO/);
  assert.equal(r.rows[0].conversationUrl,"https://app.respond.io/space/987/inbox/123");
});
test("already-shared links never offered as new, incomplete catalog not a confirmed gap",()=>{
  const out={direction:"outgoing",timestamp:new Date(now-120000).toISOString(),text:"EMP-FICTICIO"};
  const row=observed([out,input]);
  assert.equal(buildCommercialDemandSummary([row],[listing],params).rows[0].draft.kind,"clarify");
  assert.equal(buildCommercialDemandSummary([row],[],{...params,inventoryComplete:false}).counts.noMatch,0);
});
test("scope, freshness, cancellation and newer messages stop drafts",()=>{
  for(const patch of [{respond_blocked:true},{respond_record_active:false},{sales_relevant:false},{respond_conversation_status:"closed"}])
    assert.equal(commercialObservation({...base,...patch},[input],null,now),null);
  const row=observed();
  const stale=buildCommercialDemandSummary([row],[listing],{...params,now:now+3*3600000});
  assert.equal(stale.counts.drafts,0);
  assert.equal(buildCommercialDemandSummary([{...row,respond_last_outbound_at:new Date(now).toISOString()}],[listing],params).counts.drafts,0);
  const cancel={...input,text:"Ya no me interesa, no me contacten"};
  const canceled=observed([input,cancel]);
  assert.equal(buildCommercialDemandSummary([canceled],[listing],params).counts.drafts,0);
});
test("gap counted once per contact despite alternate zones and no link for unavailable option",()=>{
  const multiple={...input,text:"Busco casa en venta en Momoxpan o Zavaleta, presupuesto máximo 2.2 millones"};
  const summary=buildCommercialDemandSummary([observed([multiple])],[{...listing,status:"reserved"}],params);
  assert.equal(summary.counts.noMatch,1);
  assert.equal(summary.gaps[0].contacts,1);
  assert.equal(summary.rows[0].draft.kind,"clarify");
  assert.doesNotMatch(summary.rows[0].draft.text,/https/);
});
test("pets and negative preferences are treated as needing reconfirmation",()=>{
  const withPets={...input,text:input.text+" y tengo 3 perros"};
  const summary=buildCommercialDemandSummary([observed([withPets])],[{...listing,mascotas_permitidas:true}],params);
  assert.equal(summary.counts.compatible,0);
  assert.equal(summary.rows[0].draft.kind,"clarify");
});

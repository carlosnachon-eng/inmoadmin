import test from "node:test";
import assert from "node:assert/strict";
import { buildCommercialReconnect, respondConversationUrl } from "../lib/ejecutivo/commercialReconnect.mjs";
const now = Date.parse("2026-12-19T14:00:00Z");
const DAY=86400000;
const stamp = delta => new Date(now-delta).toISOString();
const msg=(direction,text)=>({direction,message:{text}});
const demand={status:"observed",operation:"rental",types:["house"],zones:["momoxpan"],budgets:[{max:14000}],lastInboundAt:stamp(120000),needsReconfirmation:false};
const listing={propertyCode:"EMP-TEST1",price:12000,bedrooms:3};
const base={now,demand,matching:{status:"published_compatible",matches:[listing]},snapshotAt:stamp(60000),snapshotLastInbound:stamp(120000),messages:[],latest:{direction:"incoming",timestamp:stamp(120000),message:msg("incoming","Me interesa alguna casa en renta")}};
const result=(extra={})=>buildCommercialReconnect({...base,...extra});
test("a new compatible option generates a manual draft with its validated link and published price",()=>{
  const r=result(); assert.equal(r.kind,"published_option"); assert.match(r.draft,/EMP-TEST1/); assert.match(r.draft,/12,000/); assert.match(r.draft,/confirmemos disponibilidad/);
});
test("already shared options are never repeated",()=>{
  assert.equal(result({messages:[msg("outbound","https://www.emporioinmobiliario.com.mx/propiedades/EMP-TEST1")]}).kind,"review");
});
test("recent outbound suppresses follow-up; older outbound gives reconnection without repeating links",()=>{
  assert.equal(result({latest:{direction:"outgoing",timestamp:stamp(60000),message:msg("outgoing","Te comparto opciones")}}).reason,"recent_outbound");
  const older=stamp(2*DAY);
  const r=result({snapshotLastInbound:older,demand:{...demand,lastInboundAt:older},latest:{direction:"outgoing",timestamp:older,message:msg("outgoing","Te comparto opciones")}});
  assert.equal(r.kind,"reconnect"); assert.doesNotMatch(r.draft,/https/);
});
test("fresh visit requests generate scheduling drafts, without promising dates",()=>{
  const r=result({latest:{...base.latest,message:msg("incoming","Si me gustaría coordinar una visita")}}); assert.equal(r.kind,"visit"); assert.match(r.draft,/día y horario/);
  assert.equal(result({latest:{...base.latest,message:msg("incoming","Hoy no podría pero podría ser el día de mañana o el lunes?")}}).kind,"visit");
});
test("cancelled, opted-out and noncommercial cases cannot generate outreach",()=>{
  for(const status of ["inactive_requires_review","excluded_for_review"]) assert.equal(result({demand:{status}}).draft,null);
  assert.equal(result({messages:[msg("incoming","No me contacten más")]}).draft,null);
  assert.equal(result({latest:{...base.latest,message:msg("incoming","Quiero cancelar la visita")}}).draft,null);
  assert.equal(result({latest:{...base.latest,message:msg("incoming","Reacted 👍 to ficha")}}).draft,null);
});
test("unknown, mismatched or stale message evidence suppresses draft",()=>{
  assert.equal(result({snapshotLastOutbound:stamp(1000)}).reason,"newer_snapshot_signal");
  assert.equal(result({snapshotAt:stamp(2*DAY)}).reason,"freshness_unverified");
  assert.equal(result({latest:{...base.latest,message:msg("incoming","")}}).reason,"manual_review");
  assert.equal(result({latest:{...base.latest,message:msg("incoming","👍")}}).reason,"manual_review");
});
test("uncertain or incomplete matches get clarification, never unverified property links",()=>{
  const r=result({demand:{...demand,budgets:[],needsReconfirmation:true},matching:{status:"requires_review",review:[listing]}});
  assert.equal(r.kind,"clarify"); assert.doesNotMatch(r.draft,/https/);
});
test("conversation URLs are limited to numeric identifiers on Respond.io",()=>{
  assert.equal(respondConversationUrl("123","456"),"https://app.respond.io/space/123/inbox/456");
  assert.equal(respondConversationUrl("123/evil","456"),null);
  assert.equal(respondConversationUrl(undefined,"456"),null);
});

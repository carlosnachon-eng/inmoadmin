import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDemandMoney, observeCommercialDemand, matchCommercialDemand } from '../lib/ejecutivo/commercialDemandObservation.mjs';
const now = Date.parse("2026-12-19T14:00:00Z");
const day = 86400000;
const inbound = (text, i, ago=1) => ({direction:"inbound",timestamp:now-ago*day+i*1000,messageId:String(i),message:{text}});
const out = (text, i) => ({direction:"outbound",timestamp:now-day+i*1000,messageId:String(i),message:{text}});
const observe = (texts) => observeCommercialDemand(texts.map((text,i)=>inbound(text,i)),{now});
const p = (parts={}) => ({public_id:"FICTICIO-1",titulo:"Casa en Momoxpan",tipo:"Casa",operacion:"rental",precio:12000,recamaras:3,ciudad:"San Andrés Cholula",colonia:"Momoxpan",status:"published",moneda:"MXN",estacionamientos:1,...parts});
const match = (d, ps, extra={}) => matchCommercialDemand(d,ps,{today:"2026-12-19",...extra});
test("decimal comma, thousands and ranges without inventing zeros",()=>{
 assert.equal(parseDemandMoney("2,2","millones"),2200000);
 assert.equal(parseDemandMoney("1.600.000"),1600000);
 assert.equal(parseDemandMoney("11,000"),11000);
 assert.equal(parseDemandMoney("6","mil"),6000);
 assert.equal(parseDemandMoney("2,2"),null);
 assert.equal(parseDemandMoney("2",""),null);
});
test("conditional rental budget preserves 3/4 bedroom ceilings",()=>{
 const d=observe(["Busco casa en renta en Chapulco con 3 o 4 recámaras","Mi presupuesto es máximo 11,000 para 3 recámaras y máximo 14,000 para 4"]);
 assert.equal(d.operation,"rental");
 assert.deepEqual(d.bedrooms,[3,4]);
 assert.deepEqual(d.budgets.map(b=>[b.bedrooms,b.max]),[[3,11000],[4,14000]]);
 const res=match(d,[p({colonia:"Chapulco",titulo:"Casa en Chapulco",precio:12000,recamaras:3}),p({public_id:"FICTICIO-2",colonia:"Chapulco",titulo:"Casa en Chapulco",precio:13500,recamaras:4})]);
 assert.deepEqual(res.matches.map(x=>x.propertyCode),["FICTICIO-2"]);
});
test("declared alternative zones and correct listed property",()=>{
 const d=observe(["Busco una casa o departamento en renta por Morillotla","Hasta 14,000 por El Barreal, la Recta o Momoxpan"]);
 assert.equal(d.status,"observed");
 assert.deepEqual(d.types,["house","apartment"]);
 assert.equal(d.budgets[0].max,14000);
 assert.deepEqual(d.zones,["morillotla","el barreal","recta a cholula","momoxpan"]);
 assert.equal(match(d,[p()]).status,"published_compatible");
 assert.equal(match(d,[p({status:"reserved"})]).status,"no_published_match");
});
test("price ranges and strict cap",()=>{
 const d=observe(["Busco casa en renta Puebla", "Presupuesto 5 a 6 mil"]);
 assert.deepEqual(d.budgets,[{min:5000,max:6000,bedrooms:null,maxExclusive:false}]);
 const e=observe(["Busco departamento en renta por Plaza San Diego", "Menos de 5 mil"]);
 assert.equal(e.budgets[0].max,5000);
 assert.equal(e.budgets[0].maxExclusive,true);
 assert.equal(match(e,[p({tipo:"Departamento",titulo:"Departamento Plaza San Diego",precio:5000})]).status,"no_published_match");
});
test("purchase financing and no automatic fallback above ceiling",()=>{
 const d=observe(["Busco casa o departamento en venta por Ciudad Judicial", "Presupuesto de 1.2 a 1.6 millones, con crédito hipotecario"]);
 assert.equal(d.operation,"sale");
 assert.equal(d.credit,"bank");
 assert.equal(d.budgets[0].max,1600000);
 assert.equal(match(d,[p({operacion:"sale",titulo:"Casa Ciudad Judicial",precio:2120000,creditos_aceptados:["Bancario"]})]).status,"no_published_match");
});
test("AI or human outbound claims are not prospect requirements",()=>{
 const d=observeCommercialDemand([inbound("Busco casa en renta",1),out("Hasta 14,000 en Momoxpan",2)],{now});
 assert.deepEqual(d.budgets,[]);
 assert.deepEqual(d.zones,[]);
 assert.equal(match(d,[p()]).status,"requires_review");
});
test("furnishing and actual parking count require verification",()=>{
 const d=observe(["Busco casa en renta Puebla", "Con patio grande y cochera 3 habitaciones", "No quiero con muebles", "presupuesto 19 mil"]);
 assert.equal(d.parking,1);
 assert.equal(d.unfurnished,true);
 assert.equal(d.largePatio,true);
 assert.deepEqual(d.bedrooms,[3]);
 const r=match(d,[p({ciudad:"Puebla",descripcion:"patio trasero",amueblado:"",estacionamientos:3})]);
 assert.equal(r.status,"requires_review");
 assert.ok(r.review[0].reasons.includes("large_patio_unverified"));
});
test("stale evidence cannot yield a verified current match",()=>{
 const d=observeCommercialDemand([inbound("Busco casa en renta en Momoxpan",1,49),inbound("presupuesto hasta $14,000",2,49),inbound("¿Tienen opciones similares?",3,0.1)],{now});
 assert.equal(d.needsReconfirmation,true);
 assert.equal(match(d,[p()]).status,"requires_review");
});
test("owner/admin messages excluded, incomplete data not advertised as zero inventory",()=>{
 assert.equal(observe(["Quiero rentar mi casa"]).status,"excluded_for_review");
 const d=observe(["Busco casa en renta en Momoxpan","hasta 14,000"]);
 assert.equal(match(d,[],{inventoryComplete:false}).status,"insufficient");
 assert.equal(match(d,[p({fecha_disponibilidad:"2027-01-01"})]).status,"no_published_match");
});
test("empty budget or zone remains unknown and private message text is not returned",()=>{
 const d=observe(["Busco loft en renta Puebla con estacionamiento. Mi teléfono es 1234567890"]);
 assert.equal(d.status,"observed");
 assert.equal(d.parking,1);
 assert.deepEqual(d.types,["loft"]);
 assert.equal(JSON.stringify(d).includes("1234567890"),false);
 assert.equal(match(d,[p({tipo:"Departamento",titulo:"Departamento Puebla"})]).status,"insufficient");
});
test("Infonavit amount is preserved separately, not invented as verified total budget",()=>{
 const d=observeCommercialDemand([inbound("Me da detalles de la casa de Maravillas por favor",1,49),inbound("Y qué opciones tiene de 3 recámaras por Infonavit de 2,2 millones?",2,49),inbound("¿Tienes algo en precio similar? Busco con 3 recámaras",3,0.1)],{now});
 assert.equal(d.operation,"sale");
 assert.equal(d.operationSource,"inferred_from_credit");
 assert.equal(d.financingAmount,2200000);
 assert.deepEqual(d.budgets,[]);
 assert.deepEqual(d.bedrooms,[3]);
 assert.equal(d.needsReconfirmation,true);
});
test("a customer who stopped searching is not treated as active",()=>{
 const d=observe(["Busco departamento en renta Puebla", "Presupuesto 9 mil", "Gracias, ya encontré departamento"]);
 assert.equal(d.status,"inactive_requires_review");
 assert.equal(match(d,[p()]).status,"insufficient");
});

import assert from "node:assert/strict";
import test from "node:test";
import { FIVE_CONTACT_IDS, classifyDirectRead, fiveContactPilotEnabled, readFiveContacts } from "../lib/ejecutivo/respondFiveContactPilot.mjs";

const now = Date.parse("2026-12-15T18:00:00Z");
const iso = (hoursAgo) => new Date(now - hoursAgo * 3600_000).toISOString();
const base = {
  respond_last_synced_at: iso(0), respond_conversation_status: "open",
  respond_record_active: true, respond_blocked: false,
  metadata: { message_pages_read: 1, unanswered_state: "waiting_inbound" },
  respond_unanswered_since: iso(1), respond_last_human_outbound_at: null,
};

test("sólo Producción canónica o DEV explícito con credencial habilitan lectura directa", () => {
  const env = { RESPOND_FIVE_CONTACT_READ_ENABLED: "true", SUPABASE_ENVIRONMENT: "dev", VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://hjfwjnejbcpmknvfpdcq.supabase.co", RESPOND_IO_TOKEN: "fixture" };
  assert.equal(fiveContactPilotEnabled(env), true);
  assert.equal(fiveContactPilotEnabled({ ...env, VERCEL_ENV: "production" }), false);
  assert.equal(fiveContactPilotEnabled({ ...env, VERCEL_ENV: "production", SUPABASE_ENVIRONMENT: "production", NEXT_PUBLIC_SUPABASE_URL: "https://bnzrnizrmonjxlktbhlp.supabase.co" }), true);
  assert.equal(fiveContactPilotEnabled({ ...env, RESPOND_FIVE_CONTACT_READ_ENABLED: "false" }), false);
  assert.equal(fiveContactPilotEnabled({ ...env, RESPOND_IO_TOKEN: "" }), false);
});

test("entrante reciente pendiente, antiguo en revisión, respuesta humana y cierre resueltos", () => {
  assert.equal(classifyDirectRead(base, { now }).status, "atencion_pendiente_verificada");
  assert.equal(classifyDirectRead({ ...base, respond_unanswered_since: iso(96) }, { now }).status, "requiere_revision");
  assert.equal(classifyDirectRead({ ...base, respond_last_human_outbound_at: iso(0.5) }, { now }).status, "resuelto");
  assert.equal(classifyDirectRead({ ...base, respond_conversation_status: "closed" }, { now }).status, "resuelto");
  assert.equal(classifyDirectRead({ ...base, metadata: { ...base.metadata, unanswered_state: "answered_outbound" }, respond_last_outbound_at: iso(0.5) }, { now }).status, "requiere_revision");
  assert.equal(classifyDirectRead({ ...base, respond_last_synced_at: iso(1) }, { now }).status, "datos_insuficientes");
});

test("lee exactamente cinco IDs por GET y nunca transmite cuerpo de mensajes", async () => {
  const readIds = [];
  const contacts = await readFiveContacts({
    now,
    fetchContact: async (id) => { readIds.push(id); return { id, assignee: { name: "Asesor QA" } }; },
    readMessages: async (_id, maxPages) => { assert.equal(maxPages, 1); return { messages: [{ text: "contenido privado" }], pagesRead: 1 }; },
    buildSnapshot: ({ contact }) => ({ ...base, respond_contact_id: contact.id, sales_relevant: true, mapped_profile_id: "qa", metadata: { ...base.metadata, contact_name: "Contacto QA" } }),
    profiles: [],
  });
  assert.deepEqual(readIds, FIVE_CONTACT_IDS);
  assert.equal(contacts.length, 5);
  assert.equal(JSON.stringify(contacts).includes("contenido privado"), false);
  assert.equal(contacts[0].waitingSince, base.respond_unanswered_since);
});

test("un fallo GET queda como dato insuficiente y no detiene los otros contactos", async () => {
  const contacts = await readFiveContacts({
    now,
    fetchContact: async (id) => { if (id === FIVE_CONTACT_IDS[1]) throw new Error("token privado"); return { id }; },
    readMessages: async () => ({ messages: [], pagesRead: 1 }),
    buildSnapshot: () => ({ ...base, sales_relevant: true }),
    profiles: [],
  });
  assert.equal(contacts.length, 5);
  assert.equal(contacts[1].status, "datos_insuficientes");
  assert.equal(JSON.stringify(contacts).includes("token privado"), false);
});

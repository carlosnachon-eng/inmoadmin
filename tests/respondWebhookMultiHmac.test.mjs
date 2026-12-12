import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const receiverSource = await readFile(
  new URL("../pages/api/webhooks/respond.js", import.meta.url),
  "utf8",
);
const migrationSource = await readFile(
  new URL("../supabase/migrations/202608100003_fase_2a1a_respond_incremental_webhooks.sql", import.meta.url),
  "utf8",
);
const {
  MAX_RESPOND_WEBHOOK_SIGNING_KEYS,
  extractRespondWebhookEvent,
  isValidRespondWebhookSignature,
  readRespondWebhookBody,
  resolveRespondWebhookSigningKeys,
  trustedRespondWebhookOccurredAt,
} = await import("../lib/ejecutivo/respondWebhook.js");

const BODY = {
  event_id: "qa-event-multi-hmac",
  event_type: "contact.created",
  contact: { id: 510268526 },
};
const signatureFor = (key, body = BODY) => createHmac("sha256", key)
  .update(JSON.stringify(body))
  .digest("base64");

test("pilot origin time uses official event fields, not envelope delivery time", () => {
  const envelope = { timestamp: "2026-12-09T00:01:00Z" };
  assert.equal(trustedRespondWebhookOccurredAt({ ...envelope, message: { timestamp: 1726740558441 } }, "message.received"), "2024-09-19T10:09:18.441Z");
  assert.equal(trustedRespondWebhookOccurredAt({ ...envelope, message: { timestamp: 1662965213 } }, "message.sent"), "2022-09-12T06:46:53.000Z");
  assert.equal(trustedRespondWebhookOccurredAt({ ...envelope, conversation: { conversationOpenedAt: 1663274081 } }, "conversation.opened"), "2022-09-15T20:34:41.000Z");
  assert.equal(trustedRespondWebhookOccurredAt({ ...envelope, conversation: { closedTime: 1663274081 } }, "conversation.closed"), "2022-09-15T20:34:41.000Z");
  assert.equal(trustedRespondWebhookOccurredAt(envelope, "contact.assignee.updated"), null);
  assert.equal(trustedRespondWebhookOccurredAt(envelope, "message.received"), null);
});

test("acepta la clave singular legacy", () => {
  const keys = resolveRespondWebhookSigningKeys({ legacySigningKey: "legacy-key" });
  assert.deepEqual(keys, ["legacy-key"]);
  assert.equal(isValidRespondWebhookSignature(BODY, signatureFor("legacy-key"), keys), true);
});

test("acepta primera, segunda y última clave del array", () => {
  const keys = resolveRespondWebhookSigningKeys({
    signingKeysJson: JSON.stringify(["key-1", "key-2", "key-3"]),
    legacySigningKey: "legacy-key",
  });
  assert.deepEqual(keys, ["key-1", "key-2", "key-3"]);
  for (const key of keys) {
    assert.equal(isValidRespondWebhookSignature(BODY, signatureFor(key), keys), true);
  }
});

test("acepta un array con una sola clave", () => {
  const keys = resolveRespondWebhookSigningKeys({ signingKeysJson: '["only-key"]' });
  assert.deepEqual(keys, ["only-key"]);
  assert.equal(isValidRespondWebhookSignature(BODY, signatureFor("only-key"), keys), true);
});

test("rechaza firma ausente, desconocida o de body alterado", () => {
  const keys = ["key-1", "key-2"];
  assert.equal(isValidRespondWebhookSignature(BODY, null, keys), false);
  assert.equal(isValidRespondWebhookSignature(BODY, signatureFor("other-key"), keys), false);
  assert.equal(
    isValidRespondWebhookSignature({ ...BODY, event_id: "altered" }, signatureFor("key-1"), keys),
    false,
  );
});

test("JSON inválido falla cerrado sin incluir el secreto en el error", () => {
  const invalidSecret = "not-json-secret-value";
  assert.throws(
    () => resolveRespondWebhookSigningKeys({
      signingKeysJson: invalidSecret,
      legacySigningKey: "legacy-key",
    }),
    (error) => {
      assert.equal(error.code, "respond_webhook_signing_keys_invalid");
      assert.equal(error.statusCode, 503);
      assert.doesNotMatch(error.message, new RegExp(invalidSecret));
      assert.doesNotMatch(error.message, /legacy-key/);
      return true;
    },
  );
});

test("array vacío usa fallback singular y sin fallback falla cerrado", () => {
  assert.deepEqual(
    resolveRespondWebhookSigningKeys({ signingKeysJson: "[]", legacySigningKey: "legacy-key" }),
    ["legacy-key"],
  );
  assert.throws(
    () => resolveRespondWebhookSigningKeys({ signingKeysJson: "[]", legacySigningKey: "" }),
    /Configuracion de firma webhook invalida/,
  );
});

test("deduplica claves en memoria y limita el conjunto autorizado", () => {
  assert.deepEqual(
    resolveRespondWebhookSigningKeys({
      signingKeysJson: JSON.stringify(["key-1", " key-1 ", "key-2"]),
    }),
    ["key-1", "key-2"],
  );
  assert.throws(
    () => resolveRespondWebhookSigningKeys({
      signingKeysJson: JSON.stringify(Array.from(
        { length: MAX_RESPOND_WEBHOOK_SIGNING_KEYS + 1 },
        (_, index) => `key-${index}`,
      )),
    }),
    /Configuracion de firma webhook invalida/,
  );
});

test("rechaza arrays con valores no string o vacíos", () => {
  for (const invalid of [
    ["valid", ""],
    ["valid", "   "],
    ["valid", null],
    ["valid", 123],
    { key: "not-an-array" },
  ]) {
    assert.throws(
      () => resolveRespondWebhookSigningKeys({ signingKeysJson: JSON.stringify(invalid) }),
      /Configuracion de firma webhook invalida/,
    );
  }
});

test("el evento normalizado no persiste claves ni firmas", () => {
  const event = extractRespondWebhookEvent({
    ...BODY,
    signing_key: "must-not-persist",
    signature: "must-not-persist",
  });
  assert.equal(event.eventId, BODY.event_id);
  assert.equal(event.respondContactId, String(BODY.contact.id));
  assert.deepEqual(event.payloadMeta, { routing_event_type: "contact.created" });
  assert.doesNotMatch(JSON.stringify(event), /must-not-persist/);
});

test("el evento conserva channelId estable sin conservar el body crudo", () => {
  const event = extractRespondWebhookEvent({
    event_id: "message-event",
    event_type: "message.received",
    contact: { id: "contact" },
    message: { messageId: "message", channelId: "admin-channel", text: "PII no debe entrar en meta" },
  });
  assert.equal(event.channelId, "admin-channel");
  assert.equal(event.payloadMeta.channel_id, "admin-channel");
  assert.doesNotMatch(JSON.stringify(event.payloadMeta), /PII no debe entrar/);
});

test("conserva sólo routing estructurado allowlisted sin cambiar el canal fuente", () => {
  const event = extractRespondWebhookEvent({
    event_id: "routing-event", event_type: "contact.assignee.updated",
    timestamp: "2026-08-22T18:00:00.000Z", sourceChannelId: "497382",
    contact: { id: "contact", assignee: { id: "assignee-opaque" }, team: { id: "team-admin" }, lifecycle: { id: "lifecycle-open" } },
    conversation: { channelId: "497382", inbox: { id: "inbox-admin" } },
    workflow: { id: "workflow-transfer" },
    routing: { reason: "explicit_transfer", eventType: "team_changed", routedAt: "2026-08-22T18:00:01.000Z" },
    customerName: "No debe persistirse", privateUrl: "https://private.test/route",
  });
  assert.equal(event.channelId, "497382");
  assert.deepEqual(event.payloadMeta, {
    channel_id: "497382", lifecycle_id: "lifecycle-open", assignee_id: "assignee-opaque",
    source_channel_id: "497382", team_id: "team-admin", team_inbox_id: "inbox-admin",
    workflow_id: "workflow-transfer", routing_reason: "explicit_transfer",
    routing_event_type: "team_changed", routed_at: "2026-08-22T18:00:01.000Z",
  });
  assert.doesNotMatch(JSON.stringify(event), /No debe persistirse|private\.test/);
});

test("routing metadata ausente o con URL no se inventa ni se persiste", () => {
  const event = extractRespondWebhookEvent({
    event_id: "routing-sparse", event_type: "conversation.opened",
    contact: { id: "contact" }, conversation: { channelId: "498219" },
    routing: { reason: "https://private.test/reason" },
  });
  assert.deepEqual(event.payloadMeta, { channel_id: "498219", routing_event_type: "conversation.opened" });
});

test("normaliza aliases New Incoming/Outgoing Message al constraint persistido", () => {
  const incoming = extractRespondWebhookEvent({
    event_id: "incoming-alias",
    event_type: "new_incoming_message",
    contact: { id: "contact" },
    message: { id: "incoming-message", channelId: "544519" },
  });
  const outgoing = extractRespondWebhookEvent({
    event_id: "outgoing-alias",
    event_type: "New Outgoing Message",
    contact: { id: "contact" },
    message: { id: "outgoing-message", channelId: "498219" },
  });

  assert.equal(incoming.eventType, "message.received");
  assert.equal(incoming.messageId, "incoming-message");
  assert.equal(incoming.supported, true);
  assert.equal(outgoing.eventType, "message.sent");
  assert.equal(outgoing.messageId, "outgoing-message");
  assert.equal(outgoing.supported, true);
  assert.match(migrationSource, /'message\.received'/);
  assert.match(migrationSource, /'message\.sent'/);
});

test("normaliza fechas oficiales de mensajes y conversaciones sin usar la fecha de creación del contacto", () => {
  const examples = [
    { event_type: "message.received", message: { timestamp: 1726740558441 }, expected: 1726740558441 },
    { event_type: "message.sent", message: { timestamp: 1662965213 }, expected: 1662965213000 },
    { event_type: "conversation.opened", conversation: { conversationOpenedAt: 1663274081 }, expected: 1663274081000 },
    { event_type: "conversation.closed", conversation: { openedTime: 1663274000, closedTime: 1663274081 }, expected: 1663274081000 },
  ];
  for (const [index, example] of examples.entries()) {
    const event = extractRespondWebhookEvent({
      event_id: `official-time-${index}`,
      contact: { id: 123, created_at: 1500000000 },
      ...example,
    });
    assert.equal(event.eventOccurredAt, new Date(example.expected).toISOString());
  }
});

test("receiver conserva deduplicación y no registra secretos", () => {
  assert.match(receiverSource, /resolveRespondWebhookSigningKeys\(\)/);
  assert.match(receiverSource, /error\?\.code === "23505"/);
  assert.match(receiverSource, /duplicate: true/);
  assert.match(migrationSource, /event_id text primary key/);
  assert.doesNotMatch(receiverSource, /console\.(log|info|warn)\([^\n]*(signingKey|signingKeys|signature)/);
  assert.doesNotMatch(receiverSource, /payload_meta:[^\n]*(signingKey|signingKeys|signature)/);
});

const receiverState = { insertResult: { error: null }, inserted: [], incrementalEnabled: true };
globalThis.__respondReceiverTestDeps = {
  assertSupabaseEnvironment() {},
  assertRespondIncrementalWebhooksEnabled() {
    if (!receiverState.incrementalEnabled) {
      const error = new Error("legacy_receiver_disabled");
      error.statusCode = 404;
      throw error;
    }
  },
  isRespondIncrementalWebhooksEnabled() { return receiverState.incrementalEnabled; },
  getAdminSupabase() {
    return {
      from(table) {
        assert.equal(table, "gv_respond_webhook_events");
        return {
          async insert(row) {
            receiverState.inserted.push(row);
            return receiverState.insertResult;
          },
        };
      },
    };
  },
  extractRespondWebhookEvent,
  isValidRespondWebhookSignature,
  readRespondWebhookBody,
  resolveRespondWebhookSigningKeys,
  trustedRespondWebhookOccurredAt,
  recoveryPilotContactIds() { return [String(BODY.contact.id)]; },
  recoveryNotBefore() { return "2026-12-09T00:00:00.000Z"; },
  async captureRespondAdminShadowIsolated() { return { status: "skipped", reason: "test" }; },
  async captureRespondMediaReferenceIsolated() { return { status: "skipped", reason: "test" }; },
  async routeRespondMessageIsolated() { return { route: false, reason: "disabled" }; },
};

const receiverHarnessSource = receiverSource
  .replace(/import \{ commercialQueueEligible, enqueueCommercialEvent \} from [^;]+;/,
    "const commercialQueueEligible = () => false;")
  .replace(/import \{ captureRespondAppointmentLifecycleIsolated \} from [^;]+;/,
    "const captureRespondAppointmentLifecycleIsolated = async () => ({});")
  .replace(/import \{ recoveryNotBefore, recoveryPilotContactIds \} from [^;]+;/,
    "const { recoveryNotBefore, recoveryPilotContactIds } = globalThis.__respondReceiverTestDeps;")
  .replace(
    /import \{[\s\S]*?\} from "\.\.\/\.\.\/\.\.\/lib\/ejecutivo\/workCenter";/,
    "const { assertSupabaseEnvironment, getAdminSupabase } = globalThis.__respondReceiverTestDeps;",
  )
  .replace(
    /import \{ assertRespondIncrementalWebhooksEnabled, isRespondIncrementalWebhooksEnabled \} from "\.\.\/\.\.\/\.\.\/lib\/ejecutivo\/respondSync";/,
    "const { assertRespondIncrementalWebhooksEnabled, isRespondIncrementalWebhooksEnabled } = globalThis.__respondReceiverTestDeps;",
  )
  .replace(
    /import \{[\s\S]*?\} from "\.\.\/\.\.\/\.\.\/lib\/ejecutivo\/respondWebhook";/,
    "const { extractRespondWebhookEvent, isValidRespondWebhookSignature, readRespondWebhookBody, resolveRespondWebhookSigningKeys, trustedRespondWebhookOccurredAt } = globalThis.__respondReceiverTestDeps;",
  )
  .replace(
    /import \{ captureRespondAdminShadowIsolated \} from "\.\.\/\.\.\/\.\.\/lib\/shadow\/providers\/respondAdmin";/,
    "const { captureRespondAdminShadowIsolated } = globalThis.__respondReceiverTestDeps;",
  )
  .replace(
    /import \{ routeRespondMessageIsolated \} from "\.\.\/\.\.\/\.\.\/lib\/respond\/channelRouter";/,
    "const { routeRespondMessageIsolated } = globalThis.__respondReceiverTestDeps;",
  )
  .replace(
    /import \{ captureRespondMediaReferenceIsolated \} from "\.\.\/\.\.\/\.\.\/lib\/shadow\/media\/reference";/,
    "const { captureRespondMediaReferenceIsolated } = globalThis.__respondReceiverTestDeps;",
  );
const { default: receiverHandler } = await import(
  `data:text/javascript;base64,${Buffer.from(receiverHarnessSource).toString("base64")}`
);

function requestFor(body, signature) {
  const payload = Buffer.from(JSON.stringify(body));
  return {
    method: "POST",
    headers: signature ? { "x-webhook-signature": signature } : {},
    async *[Symbol.asyncIterator]() { yield payload; },
  };
}

function responseRecorder() {
  return {
    statusCode: null,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

async function withSigningEnvironment({ plural, legacy }, callback) {
  const beforePlural = process.env.RESPOND_WEBHOOK_SIGNING_KEYS;
  const beforeLegacy = process.env.RESPOND_WEBHOOK_SIGNING_KEY;
  if (plural === undefined) delete process.env.RESPOND_WEBHOOK_SIGNING_KEYS;
  else process.env.RESPOND_WEBHOOK_SIGNING_KEYS = plural;
  if (legacy === undefined) delete process.env.RESPOND_WEBHOOK_SIGNING_KEY;
  else process.env.RESPOND_WEBHOOK_SIGNING_KEY = legacy;
  try {
    return await callback();
  } finally {
    if (beforePlural === undefined) delete process.env.RESPOND_WEBHOOK_SIGNING_KEYS;
    else process.env.RESPOND_WEBHOOK_SIGNING_KEYS = beforePlural;
    if (beforeLegacy === undefined) delete process.env.RESPOND_WEBHOOK_SIGNING_KEY;
    else process.env.RESPOND_WEBHOOK_SIGNING_KEY = beforeLegacy;
  }
}

test("piloto aislado acepta sólo el Contact ID autorizado sin habilitar receiver general", async () => {
  const previousPilot = process.env.RESPOND_RECOVERY_PILOT_ENABLED;
  receiverState.incrementalEnabled = false;
  receiverState.inserted = [];
  receiverState.insertResult = { error: null };
  process.env.RESPOND_RECOVERY_PILOT_ENABLED = "true";
  try {
    await withSigningEnvironment({ legacy: "pilot-key" }, async () => {
      const inScope = responseRecorder();
      const current = { ...BODY, event_type: "message.received", message: { timestamp: "2026-12-09T00:00:00.000Z" } };
      await receiverHandler(requestFor(current, signatureFor("pilot-key", current)), inScope);
      assert.equal(inScope.statusCode, 200);
      assert.equal(inScope.payload.pilot, true);
      assert.equal(receiverState.inserted.length, 1);
      assert.equal(receiverState.inserted[0].recovery_pilot, true);

      const outside = { ...BODY, event_id: "qa-outside", contact: { id: 510268527 } };
      const outOfScope = responseRecorder();
      await receiverHandler(requestFor(outside, signatureFor("pilot-key", outside)), outOfScope);
      assert.equal(outOfScope.statusCode, 200);
      assert.equal(outOfScope.payload.skipped, "outside_recovery_pilot");
      assert.equal(receiverState.inserted.length, 1);
    });
  } finally {
    receiverState.incrementalEnabled = true;
    if (previousPilot === undefined) delete process.env.RESPOND_RECOVERY_PILOT_ENABLED;
    else process.env.RESPOND_RECOVERY_PILOT_ENABLED = previousPilot;
  }
});

test("webhook global durante el piloto no guarda ni reintenta contactos ajenos", async () => {
  const previousPilot = process.env.RESPOND_RECOVERY_PILOT_ENABLED;
  receiverState.incrementalEnabled = true;
  receiverState.inserted = [];
  process.env.RESPOND_RECOVERY_PILOT_ENABLED = "true";
  try {
    await withSigningEnvironment({ legacy: "pilot-key" }, async () => {
      for (let index = 0; index < 3; index += 1) {
        const outside = { ...BODY, event_id: `outside-${index}`, event_type: "message.received", message: { timestamp: "2026-12-09T00:01:00Z" }, contact: { id: 510268527 + index } };
        const response = responseRecorder();
        await receiverHandler(requestFor(outside, signatureFor("pilot-key", outside)), response);
        assert.equal(response.statusCode, 200);
        assert.equal(response.payload.skipped, "outside_recovery_pilot");
      }
      assert.equal(receiverState.inserted.length, 0);
    });
  } finally {
    if (previousPilot === undefined) delete process.env.RESPOND_RECOVERY_PILOT_ENABLED;
    else process.env.RESPOND_RECOVERY_PILOT_ENABLED = previousPilot;
  }
});

test("piloto descarta eventos antiguos o sin hora y acepta el límite exacto", async () => {
  const previousPilot = process.env.RESPOND_RECOVERY_PILOT_ENABLED;
  receiverState.incrementalEnabled = true;
  receiverState.inserted = [];
  receiverState.insertResult = { error: null };
  process.env.RESPOND_RECOVERY_PILOT_ENABLED = "true";
  try {
    await withSigningEnvironment({ legacy: "pilot-key" }, async () => {
      for (const [eventId, timestamp] of [["old", "2026-12-08T23:59:59.999Z"], ["missing", undefined]]) {
        const body = { ...BODY, event_id: eventId, event_type: "message.received", timestamp: "2026-12-09T00:01:00Z", message: { timestamp } };
        const response = responseRecorder();
        await receiverHandler(requestFor(body, signatureFor("pilot-key", body)), response);
        assert.equal(response.statusCode, 200);
        assert.equal(response.payload.skipped, "outside_recovery_window");
      }
      assert.equal(receiverState.inserted.length, 0);
      const boundary = { ...BODY, event_id: "boundary", event_type: "message.received", message: { timestamp: "2026-12-09T00:00:00.000Z" } };
      const response = responseRecorder();
      await receiverHandler(requestFor(boundary, signatureFor("pilot-key", boundary)), response);
      assert.equal(response.statusCode, 200);
      assert.equal(response.payload.pilot, true);
      assert.equal(receiverState.inserted.length, 1);
    });
  } finally {
    if (previousPilot === undefined) delete process.env.RESPOND_RECOVERY_PILOT_ENABLED;
    else process.env.RESPOND_RECOVERY_PILOT_ENABLED = previousPilot;
  }
});

test("sin piloto ni receiver general no se acepta ningún evento", async () => {
  const previousPilot = process.env.RESPOND_RECOVERY_PILOT_ENABLED;
  receiverState.incrementalEnabled = false;
  receiverState.inserted = [];
  delete process.env.RESPOND_RECOVERY_PILOT_ENABLED;
  try {
    const blocked = responseRecorder();
    await receiverHandler(requestFor(BODY, signatureFor("pilot-key")), blocked);
    assert.equal(blocked.statusCode, 404);
    assert.equal(receiverState.inserted.length, 0);
  } finally {
    receiverState.incrementalEnabled = true;
    if (previousPilot !== undefined) process.env.RESPOND_RECOVERY_PILOT_ENABLED = previousPilot;
  }
});

test("receiver devuelve 401 para firma faltante o desconocida sin tocar la cola", async () => {
  await withSigningEnvironment({ plural: '["key-1","key-2"]' }, async () => {
    receiverState.inserted = [];
    for (const signature of [undefined, signatureFor("unknown")]) {
      const res = responseRecorder();
      await receiverHandler(requestFor(BODY, signature), res);
      assert.equal(res.statusCode, 401);
      assert.deepEqual(res.payload, { ok: false, error: "Firma invalida." });
    }
    assert.equal(receiverState.inserted.length, 0);
  });
});

test("receiver encola una vez y conserva respuesta idempotente para duplicado", async () => {
  await withSigningEnvironment({ plural: '["key-1","key-2"]' }, async () => {
    receiverState.inserted = [];
    receiverState.insertResult = { error: null };
    const queued = responseRecorder();
    await receiverHandler(requestFor(BODY, signatureFor("key-2")), queued);
    assert.equal(queued.statusCode, 200);
    assert.deepEqual(queued.payload, { ok: true, queued: true });
    assert.equal(receiverState.inserted.length, 1);
    assert.equal(receiverState.inserted[0].event_id, BODY.event_id);
    assert.equal(receiverState.inserted[0].event_type, BODY.event_type);
    assert.equal(receiverState.inserted[0].respond_contact_id, String(BODY.contact.id));
    assert.doesNotMatch(JSON.stringify(receiverState.inserted[0]), /key-1|key-2/);

    receiverState.insertResult = { error: { code: "23505" } };
    const duplicate = responseRecorder();
    await receiverHandler(requestFor(BODY, signatureFor("key-2")), duplicate);
    assert.equal(duplicate.statusCode, 200);
    assert.deepEqual(duplicate.payload, { ok: true, duplicate: true });
  });
});

test("receiver falla cerrado ante JSON inválido sin filtrar secretos", async () => {
  const invalidSecret = "invalid-secret-json";
  await withSigningEnvironment({ plural: invalidSecret, legacy: "legacy-secret" }, async () => {
    receiverState.inserted = [];
    const errors = [];
    const originalError = console.error;
    console.error = (...args) => errors.push(args.join(" "));
    try {
      const res = responseRecorder();
      await receiverHandler(requestFor(BODY, signatureFor("legacy-secret")), res);
      assert.equal(res.statusCode, 503);
      assert.deepEqual(res.payload, { ok: false, error: "No se pudo persistir el evento." });
      assert.equal(receiverState.inserted.length, 0);
      assert.doesNotMatch(JSON.stringify({ errors, response: res.payload }), /invalid-secret-json|legacy-secret/);
    } finally {
      console.error = originalError;
    }
  });
});

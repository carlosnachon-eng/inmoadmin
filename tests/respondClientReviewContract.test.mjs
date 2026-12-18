import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");

test("identity review is independent from opportunities and Respond writes", () => {
  const route = source("pages/api/ejecutivo/respond-client-review.js");
  assert.match(route, /profile\.role_id === "admin"/);
  assert.match(route, /respond_cliente_review_links/);
  assert.match(route, /uniqueClientPhoneCandidate\(contact, clients\)/);
  assert.match(route, /decision === "confirmed"/);
  assert.doesNotMatch(route, /from\("gv_opportunities"\)\.insert/);
  assert.doesNotMatch(route, /from\("citas"\)\.(?:insert|update|upsert|delete)/);
  assert.doesNotMatch(route, /sendRespond|respondRequest\(/);
});

test("opportunity creation requires previously confirmed identity", () => {
  const route = source("pages/api/ejecutivo/respond-commercial-link.js");
  assert.match(route, /identityReview\.data\?\.review_status !== "confirmed"/);
  assert.match(route, /identityReview\.data\.cliente_id !== clientId/);
  assert.match(route, /\["compra", "renta"\]\.includes\(evidence\.intent\?\.value\)/);
  assert.match(route, /otherOpportunities/);
});

test("a changed exact phone match is not displayed as a verified identity", () => {
  const context = source("pages/api/ejecutivo/respond-commercial-context.js");
  assert.match(context, /const phoneConflict = Boolean\(confirmedClientId/);
  assert.match(context, /const verifiedClient = !clientConflict/);
});

test("the bridge exposes neither raw phones nor messages to client roles", () => {
  const migration = source("supabase/migrations/20261218222019_respond_cliente_review_links.sql");
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all .* from anon, authenticated/);
  assert.doesNotMatch(migration, /^\s*(?:phone|message|conversation)[_a-z]*\s+/im);
});

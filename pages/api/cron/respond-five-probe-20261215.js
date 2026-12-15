import { timingSafeEqual } from "node:crypto";
import { fetchRespondContact, readRespondMessages } from "../../../lib/ejecutivo/respondSync";

export const config = { maxDuration: 60 };

// Temporary, production-only, read-only connectivity check for five contacts.
// Never returns or logs contact details, message text, credentials, or responses.
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  const expectedSecret = process.env.CRON_SECRET;
  const expected = Buffer.from(`Bearer ${expectedSecret || ""}`);
  const actual = Buffer.from(String(req.headers.authorization || ""));
  if (!expectedSecret || actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return res.status(401).json({ ok: false });
  if (process.env.VERCEL_ENV !== "production") return res.status(403).json({ ok: false });
  if (Date.now() > Date.parse("2026-12-15T18:00:00.000Z")) return res.status(200).json({ ok: true, skipped: "expired" });

  let ids;
  try { ids = JSON.parse(process.env.RESPOND_PROBE_CONTACT_IDS || ""); }
  catch { return res.status(503).json({ ok: false, reason: "missing_allowlist" }); }
  if (!Array.isArray(ids) || ids.length !== 5 || new Set(ids).size !== 5
    || ids.some(id => typeof id !== "string" || !/^[0-9]{7,10}$/.test(id)))
    return res.status(503).json({ ok: false, reason: "invalid_allowlist" });

  const results = [];
  for (const id of ids) {
    try {
      const contact = await fetchRespondContact(id);
      const messages = await readRespondMessages(id, 1);
      results.push({contact: String(contact.id) === id, messageRead: true, pages: messages.pagesRead});
    } catch (error) {
      results.push({contact: false, messageRead: false, status: error?.public?.status || "error"});
    }
  }
  const summary = {
    contactsChecked: results.length,
    contactsVerified: results.filter(x => x.contact).length,
    messageReadsSucceeded: results.filter(x => x.messageRead).length,
    errors: results.filter(x => !x.contact).map(x => x.status),
  };
  console.info("[respond-five-probe-20261215]", JSON.stringify(summary));
  return res.status(200).json({ ok: true, summary });
}

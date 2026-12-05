import respondWebhookWorker from "./respond-webhook-worker";

// Reuse the existing worker implementation with an explicit, separate cron
// route. The original scheduled endpoint can never select the pilot lane.
export default function handler(req, res) {
  return respondWebhookWorker(req, res, true);
}

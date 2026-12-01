import type { DB } from "./db";

export function telegramConfigured(env: NodeJS.ProcessEnv) {
  return (
    env.TELEGRAM_ALERTS_ENABLED === "true" &&
    /^\d{5,20}:[A-Za-z0-9_-]{30,100}$/.test(env.TELEGRAM_BOT_TOKEN || "") &&
    /^-?[1-9]\d{0,19}$/.test(env.TELEGRAM_CHAT_ID || "")
  );
}

// Deliberately excludes provider errors, profile text, balances and wallet identities.
// Telegram is an operational channel, never a transaction-approval channel.
export function alertText(alert: { id: string | number; service: string }) {
  const service = ["indexer", "worker", "signer", "signer-transport"].includes(
    alert.service,
  )
    ? alert.service
    : "service";
  return `LOOPI alert #${alert.id}: ${service} needs attention. Open LOOPI to review service health before resuming an agent. This notification does not authorize trading.`;
}

export async function deliverTelegramAlert(
  db: DB,
  env: NodeJS.ProcessEnv = process.env,
  request = fetch,
) {
  if (!telegramConfigured(env)) return { status: "disabled" };
  // A durable five-minute lease prevents overlapping engines from spamming. A
  // crash after Telegram accepts but before the DB commit can cause a duplicate.
  const alert = await db.transaction(async (tx) => {
    const row = (
      await tx.query(`SELECT id,service FROM service_alerts
      WHERE resolved=false AND telegram_sent_at IS NULL AND telegram_attempts<12
      AND (telegram_attempted_at IS NULL OR telegram_attempted_at < now() - interval '5 minutes')
      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`)
    ).rows[0];
    if (!row) return null;
    await tx.query(
      "UPDATE service_alerts SET telegram_attempted_at=now(),telegram_attempts=telegram_attempts+1 WHERE id=$1",
      [row.id],
    );
    return { id: String(row.id), service: String(row.service) };
  });
  if (!alert) return { status: "idle" };
  try {
    const response = await request(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text: alertText(alert),
          protect_content: true,
          allow_paid_broadcast: false,
          link_preview_options: { is_disabled: true },
        }),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const body = (await response.json()) as { ok?: boolean };
    if (body.ok !== true) throw new Error();
    await db.query(
      "UPDATE service_alerts SET telegram_sent_at=now(),telegram_error=NULL WHERE id=$1",
      [alert.id],
    );
    return { status: "sent" };
  } catch {
    // Neither the URL (which contains the bot token) nor response/error text is logged.
    await db.query("UPDATE service_alerts SET telegram_error=$2 WHERE id=$1", [
      alert.id,
      "Delivery not confirmed; retry after cooldown (maximum 12 attempts)",
    ]);
    return { status: "failed" };
  }
}

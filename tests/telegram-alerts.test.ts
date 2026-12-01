import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { openDb, migrate, heartbeat, type DB } from "../server/db";
import {
  deliverTelegramAlert,
  telegramConfigured,
} from "../server/telegram-alerts";
import { containerEnvironment } from "../cloudflare/settings";

let db: DB;
const env = {
  TELEGRAM_ALERTS_ENABLED: "true",
  TELEGRAM_BOT_TOKEN: "123456789:" + "x".repeat(35),
  TELEGRAM_CHAT_ID: "123456789",
};
beforeEach(async () => {
  db = await openDb();
  await migrate(db);
});
afterEach(async () => {
  await db.close();
});

it("requires explicit enablement, validates destinations and isolates bot credentials from web", async () => {
  const request = vi.fn();
  expect(
    await deliverTelegramAlert(
      db,
      { ...env, TELEGRAM_ALERTS_ENABLED: "false" },
      request,
    ),
  ).toEqual({ status: "disabled" });
  expect(request).not.toHaveBeenCalled();
  expect(telegramConfigured({ ...env, TELEGRAM_CHAT_ID: "@unverified" })).toBe(
    false,
  );
  const settings = {
    ...env,
    APP_ORIGIN: "https://loopi.test",
    DATABASE_URL: "postgres://test:test@db/test",
    PONS_RPC_URL: "https://rpc.test",
    PONS_START_BLOCK: "123",
  };
  expect(
    containerEnvironment(settings, "web").TELEGRAM_BOT_TOKEN,
  ).toBeUndefined();
  expect(containerEnvironment(settings, "engine").TELEGRAM_BOT_TOKEN).toBe(
    env.TELEGRAM_BOT_TOKEN,
  );
});

it("persists confirmed delivery, deduplicates a repeated incident and omits sensitive details", async () => {
  await heartbeat(
    db,
    "worker",
    false,
    "https://rpc/SECRET wallet 0x123 private profile",
  );
  await heartbeat(
    db,
    "worker",
    false,
    "https://rpc/SECRET wallet 0x123 private profile",
  );
  const request = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  expect(await deliverTelegramAlert(db, env, request)).toEqual({
    status: "sent",
  });
  expect(await deliverTelegramAlert(db, env, request)).toEqual({
    status: "idle",
  });
  expect(request).toHaveBeenCalledTimes(1);
  const options = request.mock.calls[0][1];
  expect(options.redirect).toBe("error");
  const body = JSON.parse(options.body);
  expect(body.allow_paid_broadcast).toBe(false);
  expect(body.text).not.toMatch(/SECRET|0x123|profile/);
  expect(
    (await db.query("SELECT telegram_sent_at FROM service_alerts")).rows[0]
      .telegram_sent_at,
  ).toBeTruthy();
});

it("leases concurrent delivery, redacts failures, retries after cooldown and caps attempts", async () => {
  await heartbeat(db, "signer", false, "Unavailable");
  const request = vi
    .fn()
    .mockRejectedValue(new Error("Secret URL " + env.TELEGRAM_BOT_TOKEN));
  const results = await Promise.all([
    deliverTelegramAlert(db, env, request),
    deliverTelegramAlert(db, env, request),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual(["failed", "idle"]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(
    JSON.stringify((await db.query("SELECT * FROM service_alerts")).rows),
  ).not.toContain(env.TELEGRAM_BOT_TOKEN);
  await db.query(
    "UPDATE service_alerts SET telegram_attempted_at=now() - interval '6 minutes'",
  );
  const success = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  expect((await deliverTelegramAlert(db, env, success)).status).toBe("sent");
  await db.query(
    "UPDATE service_alerts SET telegram_sent_at=NULL,telegram_attempts=12,telegram_attempted_at=NULL",
  );
  expect((await deliverTelegramAlert(db, env, success)).status).toBe("idle");
  expect(success).toHaveBeenCalledTimes(1);
});

it("does not notify resolved incidents and rejects Telegram JSON errors even with HTTP 200", async () => {
  await heartbeat(db, "indexer", false, "Unavailable");
  await heartbeat(db, "indexer", true, "Recovered");
  const request = vi
    .fn()
    .mockResolvedValue(
      Response.json({ ok: false, description: "private provider data" }),
    );
  expect((await deliverTelegramAlert(db, env, request)).status).toBe("idle");
  expect(request).not.toHaveBeenCalled();
  await heartbeat(db, "indexer", false, "Unavailable again");
  expect((await deliverTelegramAlert(db, env, request)).status).toBe("failed");
  expect(
    JSON.stringify((await db.query("SELECT * FROM service_alerts")).rows),
  ).not.toContain("private provider data");
});

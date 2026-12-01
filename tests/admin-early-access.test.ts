import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/api";
import { openDb, migrate, type DB } from "../server/db";
let db: DB, app: Awaited<ReturnType<typeof createApp>>, directory: string, cookie: string, csrf: string;
const origin = "http://127.0.0.1:5173", url = "/api/admin/early-access";
const previousFile = process.env.ADMIN_PASSWORD_FILE, previousPassword = process.env.ADMIN_PASSWORD;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "loopi-admin-test-"));
  process.env.ADMIN_PASSWORD_FILE = join(directory, "password.txt");
  delete process.env.ADMIN_PASSWORD;
  await writeFile(process.env.ADMIN_PASSWORD_FILE, "");
  db = await openDb(); await migrate(db); app = await createApp(db, origin);
});
afterAll(async () => {
  await app.close(); await db.close(); await rm(directory, { recursive: true, force: true });
  if (previousFile === undefined) delete process.env.ADMIN_PASSWORD_FILE; else process.env.ADMIN_PASSWORD_FILE = previousFile;
  if (previousPassword === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = previousPassword;
});
const login = (password: string, requestOrigin = origin) => app.inject({ method: "POST", url: "/api/admin/login", headers: { origin: requestOrigin }, payload: { password } });
const get = () => app.inject({ url, headers: { cookie } });
it("rejects anonymous access and empty configuration", async () => {
  expect((await app.inject(url)).statusCode).toBe(401);
  expect((await login("example-test-password")).statusCode).toBe(503);
});
it("reads the password file without restart and enforces password and origin", async () => {
  await writeFile(process.env.ADMIN_PASSWORD_FILE!, "example-test-password\n");
  expect((await login("wrong")).statusCode).toBe(401);
  expect((await login("example-test-password", "https://other.example")).statusCode).toBe(403);
  const response = await login("example-test-password");
  expect(response.statusCode).toBe(200);
  expect(response.headers["set-cookie"]).toContain("HttpOnly");
  expect(response.headers["set-cookie"]).toContain("SameSite=Strict");
  cookie = `loopi_admin=${response.cookies[0].value}`; csrf = response.json().csrf;
  expect((await get()).json()).toEqual({ total: 0, pending: 0, latest: null });
  expect((await get()).headers["cache-control"]).toBe("no-store");
});
it("counts unique wallets and pending requests", async () => {
  for (const wallet of ["0x" + "22".repeat(20), "0x" + "22".repeat(20), "0x" + "33".repeat(20)])
    await db.query("INSERT INTO early_access_requests(wallet) VALUES($1) ON CONFLICT(wallet) DO NOTHING", [wallet]);
  await db.query("UPDATE early_access_requests SET status='approved' WHERE wallet=$1", ["0x" + "33".repeat(20)]);
  expect((await get()).json()).toMatchObject({ total: 2, pending: 1 });
});
it("does not accept an admin session as a wallet session and protects logout", async () => {
  expect((await app.inject({ url: "/api/agents", headers: { cookie: cookie.replace("loopi_admin", "loopi_session") } })).statusCode).toBe(401);
  expect((await app.inject({ method: "POST", url: "/api/admin/logout", headers: { cookie, origin }, payload: {} })).statusCode).toBe(403);
});
it("changing the password revokes old sessions and login is rate limited", async () => {
  await writeFile(process.env.ADMIN_PASSWORD_FILE!, "updated-test-password");
  expect((await get()).statusCode).toBe(401);
  const response = await login("updated-test-password");
  expect(response.statusCode).toBe(200);
  cookie = `loopi_admin=${response.cookies[0].value}`; csrf = response.json().csrf;
  const logout = await app.inject({ method: "POST", url: "/api/admin/logout", headers: { cookie, origin, "x-csrf-token": csrf }, payload: {} });
  expect(logout.statusCode).toBe(200);
  expect((await get()).statusCode).toBe(401);
  let status = 0;
  for (let i = 0; i < 6; i++) status = (await login("wrong")).statusCode;
  expect(status).toBe(429);
});

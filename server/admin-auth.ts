import { readFile } from "node:fs/promises";
import { adminRevision, equalRevision } from "../shared/admin-auth";
import { token, hash } from "./auth";
import type { DB } from "./db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

async function password() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD.trim();
  const file = process.env.ADMIN_PASSWORD_FILE || (process.env.NODE_ENV !== "production" ? "secrets/admin-password.txt" : "");
  if (!file) return "";
  try { return (await readFile(file, "utf8")).trim(); } catch { return ""; }
}
export function registerAdmin(app: FastifyInstance, db: DB, origin: string) {
  const cookie = { path: "/api/admin", httpOnly: true, sameSite: "strict" as const, secure: origin.startsWith("https:"), maxAge: 8 * 60 * 60 };
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/api/admin/")) return;
    reply.header("Cache-Control", "no-store");
    if (req.url === "/api/admin/login") return;
    const secret = await password();
    const id = req.cookies.loopi_admin;
    if (!secret || !id) return reply.code(401).send({ error: "Sign in with the administrator password" });
    const session = (await db.query("SELECT * FROM sessions WHERE id=$1 AND expires_at>now()", [hash(id)])).rows[0];
    if (!session || !equalRevision(session.owner, await adminRevision(secret, origin)))
      return reply.code(401).send({ error: "Session expired. Sign in again" });
    if (req.method !== "GET" && req.headers["x-csrf-token"] !== session.csrf)
      return reply.code(403).send({ error: "Invalid request token" });
    (req as any).adminSession = session;
  });
  app.post("/api/admin/login", { bodyLimit: 4096, config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const input = z.object({ password: z.string().min(1).max(1024) }).strict().parse(req.body);
    const secret = await password();
    if (!secret) return reply.code(503).send({ error: "Administrator password is not configured yet" });
    const revision = await adminRevision(secret, origin);
    if (!equalRevision(revision, await adminRevision(input.password, origin)))
      return reply.code(401).send({ error: "Incorrect password" });
    const id = token(), csrf = token();
    await db.query("INSERT INTO sessions(id,owner,csrf,expires_at) VALUES($1,$2,$3,$4)", [hash(id), revision, csrf, new Date(Date.now() + 8 * 3600000)]);
    if (req.cookies.loopi_admin) await db.query("DELETE FROM sessions WHERE id=$1", [hash(req.cookies.loopi_admin)]);
    reply.setCookie("loopi_admin", id, cookie);
    return { authenticated: true, csrf };
  });
  app.get("/api/admin/session", async req => ({ authenticated: true, csrf: (req as any).adminSession.csrf }));
  app.post("/api/admin/logout", async (req, reply) => {
    await db.query("DELETE FROM sessions WHERE id=$1", [hash(req.cookies.loopi_admin!)]);
    reply.clearCookie("loopi_admin", cookie);
    return { ok: true };
  });
}

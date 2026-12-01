import { studioApi, cleanupStudio, type StudioDatabase } from "./studio-api";
import { studioCutover } from "./studio-cutover";
// The fallback remains explicit until the D1 binding and exact origin are configured.
const blockers = [
  "This deployment provides the agent studio and browser-local drafts only.",
  "Wallet sign-in, server-saved agents and background execution are not connected.",
  "Live trading is disabled. A verified backend and trading prerequisites are required.",
];
const unavailable =
  "This site currently supports browser-local drafts only. Wallet sign-in, cloud saving and trading require the backend to be connected.";

export default {
  async fetch(
    request: Request,
    env: {
      ASSETS: { fetch(request: Request): Promise<Response> };
      DB?: StudioDatabase;
      APP_ORIGIN?: string;
      ADMIN_PASSWORD?: string;
      STUDIO_CUTOVER?: string;
      ELYSIUM_DEPLOYMENT_BUNDLE_ID?: string;
      EXECUTION_API?: { fetch(request: Request): Promise<Response> };
    },
  ): Promise<Response> {
    const cutover = studioCutover(request, env.STUDIO_CUTOVER);
    if (cutover) return cutover;
    const path = new URL(request.url).pathname;
    if (path !== "/api" && !path.startsWith("/api/"))
      return env.ASSETS.fetch(request);
    const studioOnly = path === "/api/early-access" || path.startsWith("/api/admin/");
    if (env.EXECUTION_API && !studioOnly) return env.EXECUTION_API.fetch(request);
    if (env.DB && env.APP_ORIGIN)
      return studioApi(request, { ...env, DB: env.DB, APP_ORIGIN: env.APP_ORIGIN });
    const headers = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (request.method === "GET") {
      if (path === "/api/session")
        return Response.json({ owner: null }, { headers });
      if (path === "/api/livez")
        return Response.json(
          { status: "ok", deployment: "studio-only", backend: "not-connected" },
          { headers },
        );
      if (path === "/api/health")
        return Response.json(
          {
            status: "blocked",
            deployment: "studio-only",
            blockers,
            services: [],
            scope: "Agent configuration studio · browser-local drafts",
            protocolRisk: "No live execution is available on this deployment.",
          },
          { headers },
        );
    }
    return Response.json(
      { error: unavailable, code: "BACKEND_NOT_CONNECTED" },
      { status: 503, headers },
    );
  },
  async scheduled(_event: unknown, env: { DB?: StudioDatabase }) {
    if (env.DB) await cleanupStudio(env.DB);
  },
};

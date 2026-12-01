import { DurableObject } from "cloudflare:workers";
import { environmentRevision } from "../shared/live-release";
import {
  containerEnvironment,
  gatewayHeaders,
  containerDiagnostic,
  containerRequest,
} from "./settings";

interface Env {
  WEB: DurableObjectNamespace<WebContainer>;
  ENGINE: DurableObjectNamespace<EngineContainer>;
  APP_ORIGIN: string;
  ADMIN_PASSWORD?: string;
  DATABASE_URL?: string;
  DB_BACKEND?: string;
  DATABASE_SERVICE?: Fetcher;
  D1_AUTH_TOKEN?: string;
  STUDIO_MAINTENANCE?: string;
  PONS_RPC_URL?: string;
  AGENT_BUNDLER_URL?: string;
  AGENT_BUNDLER_PROVIDER?: string;
  PONS_RPC_MIN_SPACING_MS?: string;
  ENGINE_RPC_MIN_SPACING_MS?: string;
  PONS_ARCHIVE_RPC_URL?: string;
  PONS_START_BLOCK?: string;
  PONS_CONFIRMATIONS?: string;
  PONS_LOG_BLOCK_RANGE?: string;
  PONS_INDEX_BATCH_BLOCKS?: string;
  PONS_INDEX_RPC_URL?: string;
  MARKET_DATA_MODE?: string;
  VERIFIED_MANIFEST_JSON?: string;
  EXECUTION_MODE?: string;
  DEPLOYMENT_REVISION?: string;
  ENGINE_DEPLOYMENT_REVISION?: string;
  BACKGROUND_ENABLED: string;
  ENGINE_PREFLIGHT?: string;
  SIGNER_SERVICE?: Fetcher;
  SIGNER_AUTH_TOKEN?: string;
  TELEGRAM_ALERTS_ENABLED?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}

abstract class ServiceContainer extends DurableObject<Env> {
  private starting?: Promise<void>;
  abstract role: "web" | "engine";

  async ready() {
    if (this.starting) return this.starting;
    this.starting = this.ensureReady();
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }

  private async ensureReady() {
    const container = this.ctx.container;
    if (!container) throw new Error("Container binding missing");
    // Install the D1 route before Node's startup schema check can issue a request.
    if (this.env.DB_BACKEND === "d1") {
      if (!this.env.DATABASE_SERVICE)
        throw new Error("Private D1 binding missing");
      await container.interceptOutboundHttp(
        "loopi-db.internal",
        this.env.DATABASE_SERVICE,
      );
    }
    const env = containerEnvironment(
      {
        APP_ORIGIN: this.env.APP_ORIGIN,
        ADMIN_PASSWORD: this.env.ADMIN_PASSWORD,
        DATABASE_URL: this.env.DATABASE_URL,
        DB_BACKEND: this.env.DB_BACKEND,
        D1_AUTH_TOKEN: this.env.D1_AUTH_TOKEN,
        PONS_RPC_URL: this.env.PONS_RPC_URL,
        AGENT_BUNDLER_URL: this.env.AGENT_BUNDLER_URL,
        AGENT_BUNDLER_PROVIDER: this.env.AGENT_BUNDLER_PROVIDER,
        PONS_RPC_MIN_SPACING_MS: this.env.PONS_RPC_MIN_SPACING_MS,
        ENGINE_RPC_MIN_SPACING_MS: this.env.ENGINE_RPC_MIN_SPACING_MS,
        PONS_ARCHIVE_RPC_URL: this.env.PONS_ARCHIVE_RPC_URL,
        PONS_START_BLOCK: this.env.PONS_START_BLOCK,
        PONS_CONFIRMATIONS: this.env.PONS_CONFIRMATIONS,
        PONS_LOG_BLOCK_RANGE: this.env.PONS_LOG_BLOCK_RANGE,
        PONS_INDEX_BATCH_BLOCKS: this.env.PONS_INDEX_BATCH_BLOCKS,
        PONS_INDEX_RPC_URL: this.env.PONS_INDEX_RPC_URL,
        MARKET_DATA_MODE: this.env.MARKET_DATA_MODE,
        VERIFIED_MANIFEST_JSON: this.env.VERIFIED_MANIFEST_JSON,
        EXECUTION_MODE: this.env.EXECUTION_MODE,
        DEPLOYMENT_REVISION: this.env.DEPLOYMENT_REVISION,
        ENGINE_DEPLOYMENT_REVISION: this.env.ENGINE_DEPLOYMENT_REVISION,
        BACKGROUND_ENABLED: this.env.BACKGROUND_ENABLED,
        TELEGRAM_ALERTS_ENABLED: this.env.TELEGRAM_ALERTS_ENABLED,
        TELEGRAM_BOT_TOKEN:
          this.role === "engine" ? this.env.TELEGRAM_BOT_TOKEN : undefined,
        TELEGRAM_CHAT_ID:
          this.role === "engine" ? this.env.TELEGRAM_CHAT_ID : undefined,
        SIGNER_AUTH_TOKEN:
          this.role === "engine" ? this.env.SIGNER_AUTH_TOKEN : undefined,
      },
      this.role,
    );
    const revision = await environmentRevision(env);
    if (
      container.running &&
      (await this.ctx.storage.get("environmentRevision")) !== revision
    )
      await container.destroy();
    // Install private transport before the engine makes its first signer probe.
    if (this.role === "engine" && this.env.SIGNER_AUTH_TOKEN) {
      if (!this.env.SIGNER_SERVICE)
        throw new Error("Private signer service binding is missing");
      await container.interceptOutboundHttp(
        "loopi-signer.internal",
        this.env.SIGNER_SERVICE,
      );
    }
    if (!container.running) {
      container.start({
        enableInternet: true,
        env,
        entrypoint: [
          "node",
          `dist-server/${this.role === "web" ? "main" : "engine-main"}.mjs`,
        ],
      });
      await this.ctx.storage.put("environmentRevision", revision);
      // Alarms and the inactivity timeout keep the engine available. Do not
      // leave a pending monitor() that pins the previous deployment while it
      // drains. The readiness probe catches startup failures; alarms recover.
    }
    await container.setInactivityTimeout(5 * 60 * 1000);
    // Probe GET only. Never retry a user's mutating request after an ambiguous transport failure.
    const path = this.role === "web" ? "/api/livez" : "/health";
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const response = await container
          .getTcpPort(3001)
          .fetch(`http://container${path}`, {
            signal: AbortSignal.timeout(2000),
          });
        if (response.ok && this.role === "engine") {
          const actual = (await response.json()) as {
            revision?: string;
            live?: boolean;
            marketDataMode?: string;
          };
          if (
            actual.revision !== (env.DEPLOYMENT_REVISION || "") ||
            actual.live !== (env.LIVE_TRADING_ENABLED === "true") ||
            actual.marketDataMode !== (env.MARKET_DATA_MODE || "archive")
          ) {
            await container.destroy();
            throw new Error(
              "Engine configuration changed; restarting on next scheduler tick",
            );
          }
          return;
        }
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        /* Container startup and migrations may take time. */
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("Container readiness timed out");
  }
}

export class WebContainer extends ServiceContainer {
  role = "web" as const;
  async fetch(request: Request) {
    await this.ready();
    return this.ctx
      .container!.getTcpPort(3001)
      .fetch(containerRequest(request));
  }
}

export class EngineContainer extends ServiceContainer {
  role = "engine" as const;
  async tick() {
    console.log("Engine tick", {
      background: this.env.BACKGROUND_ENABLED === "true",
      preflight: this.env.ENGINE_PREFLIGHT === "true",
      running: this.ctx.container?.running,
    });
    if (
      this.env.BACKGROUND_ENABLED !== "true" &&
      this.env.ENGINE_PREFLIGHT !== "true"
    ) {
      await this.ctx.storage.deleteAlarm();
      if (this.ctx.container?.running) await this.ctx.container.destroy();
      return;
    }
    // Schedule before startup so a startup failure still has a recovery attempt.
    if (this.env.BACKGROUND_ENABLED === "true")
      await this.ctx.storage.setAlarm(Date.now() + 30_000);
    else await this.ctx.storage.deleteAlarm();
    await this.ready();
    console.log("Engine ready", { running: this.ctx.container?.running });
    if (
      this.env.ENGINE_PREFLIGHT === "true" &&
      this.env.BACKGROUND_ENABLED !== "true"
    ) {
      const response = await this.ctx
        .container!.getTcpPort(3001)
        .fetch("http://container/preflight", { method: "POST" });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Private signer preflight failed");
    }
  }
  async alarm() {
    await this.tick();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).origin !== env.APP_ORIGIN)
      return new Response("Configure LOOPI's canonical domain before use", {
        status: 503,
      });
    if (
      env.STUDIO_MAINTENANCE === "true" &&
      new URL(request.url).pathname.startsWith("/api/") &&
      !["GET", "HEAD", "OPTIONS"].includes(request.method)
    )
      return Response.json(
        {
          error: "LOOPI is moving its database. Please retry shortly.",
          code: "DATABASE_MAINTENANCE",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    try {
      const headers = gatewayHeaders(
        request.headers,
        request.headers.get("cf-connecting-ip"),
      );
      const response = await env.WEB.get(
        env.WEB.idFromName("loopi-web-v1"),
      ).fetch(containerRequest(new Request(request, { headers })));
      const result = new Response(response.body, response);
      result.headers.set("Strict-Transport-Security", "max-age=31536000");
      result.headers.set("X-Content-Type-Options", "nosniff");
      result.headers.set("Referrer-Policy", "same-origin");
      if (new URL(request.url).pathname.startsWith("/api/"))
        result.headers.set("Cache-Control", "no-store");
      return result;
    } catch (error) {
      console.error(
        "LOOPI gateway unavailable",
        containerDiagnostic(error, [
          env.DATABASE_URL,
          env.D1_AUTH_TOKEN,
          env.PONS_RPC_URL,
          env.SIGNER_AUTH_TOKEN,
          env.TELEGRAM_BOT_TOKEN,
          env.TELEGRAM_CHAT_ID,
        ]),
      );
      return Response.json(
        {
          error:
            "LOOPI is temporarily unavailable. Check service configuration and database health.",
        },
        {
          status: 503,
          headers: { "Cache-Control": "no-store", "Retry-After": "10" },
        },
      );
    }
  },
  async scheduled(_event: ScheduledController, env: Env) {
    console.log("Engine scheduler", {
      background: env.BACKGROUND_ENABLED === "true",
      preflight: env.ENGINE_PREFLIGHT === "true",
      executionMode: env.EXECUTION_MODE || "standby",
    });
    await env.ENGINE.get(env.ENGINE.idFromName("loopi-engine-v1")).tick();
  },
} satisfies ExportedHandler<Env>;

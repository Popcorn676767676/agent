import { DurableObject } from "cloudflare:workers";
import { environmentRevision } from "../shared/live-release";
import { containerRequest, containerDiagnostic } from "./settings";
import {
  allowedSignerRequest,
  signerAuthorized,
  signerContainerEnvironment,
} from "./private-signer";

interface Env {
  SIGNER: DurableObjectNamespace<SignerContainer>;
  DATABASE_URL?: string;
  DB_BACKEND?: string;
  DATABASE_SERVICE?: Fetcher;
  D1_AUTH_TOKEN?: string;
  PONS_RPC_URL?: string;
  SIGNER_AUTH_TOKEN?: string;
  OPERATOR_PRIVATE_KEY?: string;
  OPERATOR_KEY_FILE?: string;
  EXECUTION_MODE?: string;
  DEPLOYMENT_REVISION?: string;
  VERIFIED_MANIFEST_JSON?: string;
}

export class SignerContainer extends DurableObject<Env> {
  private starting?: Promise<void>;
  private async ready() {
    if (this.starting) return this.starting;
    this.starting = this.startAndProbe();
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }
  private async startAndProbe() {
    const container = this.ctx.container;
    if (!container) throw new Error("Signer container missing");
    const env = signerContainerEnvironment({
      ...this.env,
      SIGNER: undefined,
      DATABASE_SERVICE: undefined,
    });
    const revision = await environmentRevision(env);
    if (
      container.running &&
      (await this.ctx.storage.get("environmentRevision")) !== revision
    )
      await container.destroy();
    if (this.env.DB_BACKEND === "d1") {
      if (!this.env.DATABASE_SERVICE)
        throw new Error("Private D1 binding missing");
      await container.interceptOutboundHttp(
        "loopi-db.internal",
        this.env.DATABASE_SERVICE,
      );
    }
    if (!container.running) {
      container.start({
        enableInternet: true,
        env,
        entrypoint: ["node", "dist-server/signing-service.mjs"],
      });
      await this.ctx.storage.put("environmentRevision", revision);
      this.ctx.waitUntil(
        container
          .monitor()
          .catch(() => console.error("Private signer stopped")),
      );
    }
    await container.setInactivityTimeout(5 * 60 * 1000);
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const response = await container
          .getTcpPort(3002)
          .fetch("http://container/v1/health", {
            headers: { authorization: `Bearer ${this.env.SIGNER_AUTH_TOKEN}` },
            signal: AbortSignal.timeout(2000),
          });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        /* No error details or environment values in logs. */
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("Private signer readiness timed out");
  }
  async fetch(request: Request) {
    if (!(await signerAuthorized(request, this.env.SIGNER_AUTH_TOKEN)))
      return new Response("Unauthorized", { status: 401 });
    if (!allowedSignerRequest(request))
      return new Response("Not found", { status: 404 });
    await this.ready();
    return this.ctx
      .container!.getTcpPort(3002)
      .fetch(containerRequest(request));
  }
}

export default {
  async fetch(request: Request, env: Env) {
    // Authenticate before booting compute, including for health requests.
    if (!(await signerAuthorized(request, env.SIGNER_AUTH_TOKEN)))
      return new Response("Unauthorized", { status: 401 });
    if (!allowedSignerRequest(request))
      return new Response("Not found", { status: 404 });
    try {
      const result = await env.SIGNER.get(
        env.SIGNER.idFromName("loopi-signer-v1"),
      ).fetch(containerRequest(request));
      const response = new Response(result.body, result);
      response.headers.set("Cache-Control", "no-store");
      return response;
    } catch (error) {
      console.error(
        "Private signer unavailable",
        containerDiagnostic(error, [
          env.DATABASE_URL,
          env.D1_AUTH_TOKEN,
          env.PONS_RPC_URL,
          env.SIGNER_AUTH_TOKEN,
          env.OPERATOR_PRIVATE_KEY,
        ]),
      );
      return Response.json(
        { error: "Private signer unavailable" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
  },
} satisfies ExportedHandler<Env>;

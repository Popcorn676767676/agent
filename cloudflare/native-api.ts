import elysiumDeployments from "../config/elysium-deployments.json";
import { registerApi } from "../server/api-routes";
import { withRpcReadBudget } from "../server/rpc-budget";
import { executionDatabase } from "./native-services";
import { nativeApiRouter } from "./native-api-router";
import type { StudioDatabase } from "./studio-api";

interface Env {
  DATABASE_SERVICE: Fetcher;
  D1_AUTH_TOKEN?: string;
  RATE_DB: StudioDatabase;
  APP_ORIGIN: string;
  ELYSIUM_DEPLOYMENT_BUNDLE_ID?: string;
}

export default {
  async fetch(request: Request, env: Env) {
    if (
      new URL(request.url).origin !== env.APP_ORIGIN ||
      !env.APP_ORIGIN.startsWith("https://")
    ) {
      return Response.json(
        { error: "Unexpected application origin" },
        { status: 403 },
      );
    }
    const db = executionDatabase(env.DATABASE_SERVICE, env.D1_AUTH_TOKEN);
    const { router, handle } = nativeApiRouter(env.RATE_DB);
    registerApi(
      router,
      db,
      env.APP_ORIGIN,
      env.ELYSIUM_DEPLOYMENT_BUNDLE_ID === elysiumDeployments.bundleId
        ? elysiumDeployments
        : null,
    );
    return withRpcReadBudget(() => handle(request));
  },
} satisfies ExportedHandler<Env>;

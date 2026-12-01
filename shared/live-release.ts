import { z } from "zod";
import { ELYSIUM_CHAIN_ID, MONTRA_POOL_MANAGER, MONTRA_REGISTRY } from "./network";
import {
  lifecycleVerified,
  mainnetDirectApprovalSchema,
} from "./verification-policy";

// Deployment settings cannot replace per-agent, on-chain owner authorization.
// Standby remains the default. Never manufacture review/test evidence here.
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((v) => !/^0x0+$/.test(v));
const identity = z.object({
  address,
  codeHash: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .refine((v) => !/^0x0+$/.test(v)),
});
const release = z
  .object({
    chainId: z.union([z.literal(4663), z.literal(ELYSIUM_CHAIN_ID)]),
    operator: address,
    walletFactory: address,
    v4Executor: address,
    reviewed: z.literal(true),
    forkTestsPassed: z.literal(true),
    testnetTestsPassed: z.boolean(),
    mainnetDirectApproval: mainnetDirectApprovalSchema.optional(),
    sourceReviewId: z.string().trim().min(1),
    contracts: z.object({
      factory: identity,
      hook: identity,
      poolManager: identity,
      walletFactory: identity,
      v4Executor: identity,
      quoter: identity,
      montraRegistry: identity.optional(),
      montraFactory: identity.optional(),
      montraLens: identity.optional(),
      montraRouter: identity.optional(),
    }),
  })
  .refine(
    lifecycleVerified,
    "Fork evidence and a verified launch path are required",
  );
export function liveRelease(settings: Record<string, string | undefined>) {
  if (!settings.EXECUTION_MODE || settings.EXECUTION_MODE === "standby")
    return null;
  if (settings.EXECUTION_MODE !== "live")
    throw new Error("Unknown execution mode");
  let manifest: z.infer<typeof release>;
  try {
    manifest = release.parse(JSON.parse(settings.VERIFIED_MANIFEST_JSON || ""));
  } catch {
    throw new Error(
      "Live release requires deployed identities, review, fork evidence and an approved verification path",
    );
  }
  if (
    manifest.walletFactory.toLowerCase() !==
      manifest.contracts.walletFactory.address.toLowerCase() ||
    manifest.v4Executor.toLowerCase() !==
      manifest.contracts.v4Executor.address.toLowerCase()
  )
    throw new Error("Live deployment addresses do not match");
  if (manifest.chainId === ELYSIUM_CHAIN_ID) {
    const c = manifest.contracts;
    const executor = manifest.v4Executor.toLowerCase();
    if (
      c.montraRegistry?.address.toLowerCase() !== MONTRA_REGISTRY.toLowerCase() ||
      c.poolManager.address.toLowerCase() !== MONTRA_POOL_MANAGER ||
      c.factory.address.toLowerCase() !== executor ||
      c.quoter.address.toLowerCase() !== executor ||
      !c.montraFactory || !c.montraLens || !c.montraRouter
    )
      throw new Error("Live release requires the reviewed Montra deployment");
  }
  return manifest;
}

export async function environmentRevision(environment: Record<string, string>) {
  const input = JSON.stringify(
    Object.entries(environment).sort(([a], [b]) => a.localeCompare(b)),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

import { z } from "zod";
import { ELYSIUM_CHAIN_ID } from "./network";

export const LAUNCH_OWNER =
  "0x669513beb2276E671780c6A6f75E3859915f0CaA" as const;
export const ELYSIUM_LAUNCH_OWNER =
  "0xeAdF628e229C596A8d3B09272203290F49F67857" as const;

export function launchOwner(chainId: number) {
  return chainId === ELYSIUM_CHAIN_ID ? ELYSIUM_LAUNCH_OWNER : LAUNCH_OWNER;
}
// Records the owner's explicit choice of verification path, not a test pass,
// audit or permission to sign/broadcast transactions on their behalf.
export const mainnetDirectApprovalSchema = z
  .object({
    owner: z.literal(LAUNCH_OWNER),
    reference: z.literal("docs/mainnet-launch.md#owner-decision"),
    publicTestnetOmitted: z.literal(true),
  })
  .strict();
export type MainnetDirectApproval = z.infer<typeof mainnetDirectApprovalSchema>;
export function lifecycleVerified(evidence: {
  chainId?: number;
  forkTestsPassed: boolean;
  testnetTestsPassed: boolean;
  mainnetDirectApproval?: MainnetDirectApproval;
}) {
  return (
    evidence.forkTestsPassed &&
    (evidence.testnetTestsPassed ||
      (evidence.chainId !== ELYSIUM_CHAIN_ID &&
        mainnetDirectApprovalSchema.safeParse(evidence.mainnetDirectApproval).success))
  );
}

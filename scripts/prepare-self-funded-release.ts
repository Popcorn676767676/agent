import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createPublicClient, http, keccak256 } from "viem";
import { AGENT_ENTRY_POINT } from "../shared/self-funded";
import { parseManifest, PonsAdapter } from "../server/pons";
import { SELF_FUNDED_REVIEW_ID } from "../server/auto-wallet";
const artifact = JSON.parse(
  readFileSync("config/self-funded-wallet.json", "utf8"),
);
const sourceHash = createHash("sha256")
  .update(readFileSync("contracts/SelfFundedAgentWallet.sol"))
  .digest("hex");
if (artifact.sourceSha256 !== sourceHash)
  throw Error("Artifact does not match source");
const review = readFileSync("docs/self-funded-v4-review.md", "utf8");
if (!review.includes(`sha256-${sourceHash}`))
  throw Error("Matching implementation review required");
const milo = JSON.parse(readFileSync("docs/fork-milo-v4-result.json", "utf8"));
if (
  !milo.success ||
  milo.externalTransactionsSubmitted ||
  milo.sourceSha256 !== sourceHash ||
  !milo.validationRuleRegressionPassed
)
  throw Error(
    "Matching Milo balance and validation regression evidence required",
  );
const fork = JSON.parse(
  readFileSync("docs/fork-self-funded-result.json", "utf8"),
);
if (
  !fork.success ||
  fork.externalTransactionsSubmitted ||
  !fork.checks.some(
    (c: any) =>
      c.passed &&
      c.name ===
        "v3 regression reproduces forbidden SELFBALANCE on the same fork",
  ) ||
  !fork.checks.some(
    (c: any) =>
      c.passed &&
      c.name ===
        "unstaked account validation trace satisfies scoped ERC-7562 checks",
  ) ||
  fork.sourceSha256["SelfFundedAgentWallet.sol"] !== sourceHash
)
  throw Error("Matching successful fork evidence required");
const provider = readFileSync("secrets/agent-bundler-url.txt", "utf8").trim();
const primary = createPublicClient({
  transport: http(provider, { retryCount: 0, timeout: 20000 }),
});
const independent = createPublicClient({
  transport: http("https://rpc.mainnet.chain.robinhood.com", {
    retryCount: 0,
    timeout: 20000,
  }),
});
try {
  const [chainA, chainB, codeA, codeB] = await Promise.all([
    primary.getChainId(),
    independent.getChainId(),
    primary.getCode({ address: AGENT_ENTRY_POINT }),
    independent.getCode({ address: AGENT_ENTRY_POINT }),
  ]);
  if (
    chainA !== 4663 ||
    chainB !== 4663 ||
    !codeA ||
    codeA === "0x" ||
    codeA !== codeB
  )
    throw Error("EntryPoint identity verification failed");
  const manifest = JSON.parse(
    readFileSync("artifacts/verified-mainnet-manifest.json", "utf8"),
  );
  manifest.contracts.entryPoint = {
    address: AGENT_ENTRY_POINT,
    codeHash: keccak256(codeA),
  };
  manifest.selfFundedWalletReviewId = SELF_FUNDED_REVIEW_ID;
  const parsed = parseManifest(manifest);
  await new PonsAdapter(primary).verify(parsed);
  writeFileSync(
    "artifacts/verified-self-funded-v4-manifest.json",
    JSON.stringify(manifest, null, 2),
  );
  console.log(
    "Manifest prepared; existing identities verified; EntryPoint code matches two RPC sources.",
  );
  console.log("Wallet source SHA256", sourceHash);
  console.log("EntryPoint code hash", keccak256(codeA));
} catch {
  console.error("Release identity checks failed; endpoints omitted.");
  process.exitCode = 1;
}

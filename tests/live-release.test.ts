import { expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { liveRelease, environmentRevision } from "../shared/live-release";
import { operatorAccount } from "../server/operator-key";
import { signerContainerEnvironment } from "../cloudflare/private-signer";
import { containerEnvironment } from "../cloudflare/settings";
import { ELYSIUM_LAUNCH_OWNER, LAUNCH_OWNER, lifecycleVerified } from "../shared/verification-policy";
import { ELYSIUM_CHAIN_ID } from "../shared/network";

// Disposable, unfunded fixture only. Never uploaded or used on a public chain.
const key = `0x${"31".repeat(32)}` as const;
const operator = privateKeyToAccount(key).address;
const identity = { address: operator, codeHash: `0x${"ab".repeat(32)}` };
const manifest = {
  chainId: 4663,
  operator,
  walletFactory: operator,
  v4Executor: operator,
  reviewed: true,
  forkTestsPassed: true,
  testnetTestsPassed: true,
  sourceReviewId: "TEST FIXTURE ONLY",
  contracts: Object.fromEntries(
    [
      "factory",
      "hook",
      "poolManager",
      "walletFactory",
      "v4Executor",
      "quoter",
    ].map((n) => [n, identity]),
  ),
};
const settings = {
  DB_BACKEND: "d1",
  D1_AUTH_TOKEN: "d".repeat(64),
  SIGNER_AUTH_TOKEN: "s".repeat(64),
  APP_ORIGIN: "https://loopi.test",
  PONS_RPC_URL: "https://rpc.test",
  PONS_START_BLOCK: "1",
  EXECUTION_MODE: "live",
  VERIFIED_MANIFEST_JSON: JSON.stringify(manifest),
  OPERATOR_PRIVATE_KEY: key,
};

it("records the owner-approved direct-mainnet path without claiming testnet success", () => {
  const direct = {
    ...manifest,
    testnetTestsPassed: false,
    mainnetDirectApproval: {
      owner: LAUNCH_OWNER,
      reference: "docs/mainnet-launch.md#owner-decision",
      publicTestnetOmitted: true,
    },
  };
  expect(
    liveRelease({ ...settings, VERIFIED_MANIFEST_JSON: JSON.stringify(direct) })
      ?.testnetTestsPassed,
  ).toBe(false);
  for (const patch of [
    { forkTestsPassed: false },
    { reviewed: false },
    {
      mainnetDirectApproval: {
        ...direct.mainnetDirectApproval,
        owner: operator,
      },
    },
  ])
    expect(() =>
      liveRelease({
        ...settings,
        VERIFIED_MANIFEST_JSON: JSON.stringify({ ...direct, ...patch }),
      }),
    ).toThrow();
});

it("binds the approved Elysium mainnet path to the Elysium owner and fork evidence", () => {
  const evidence = {
    chainId: ELYSIUM_CHAIN_ID,
    testnetTestsPassed: false,
    forkTestsPassed: true,
    mainnetDirectApproval: {
      owner: ELYSIUM_LAUNCH_OWNER,
      reference: "docs/elysium-mainnet.md#owner-decision",
      publicTestnetOmitted: true,
    } as const,
  };
  expect(lifecycleVerified(evidence)).toBe(true);
  expect(lifecycleVerified({ ...evidence, chainId: 4663 })).toBe(false);
  expect(lifecycleVerified({ ...evidence, forkTestsPassed: false })).toBe(false);
  expect(lifecycleVerified({ ...evidence, mainnetDirectApproval: undefined })).toBe(false);
});

it("defaults to standby and rejects incomplete live deployment evidence", () => {
  expect(liveRelease({ LIVE_TRADING_ENABLED: "true" })).toBeNull();
  for (const change of [
    { reviewed: false },
    { testnetTestsPassed: false },
    { forkTestsPassed: false },
    { sourceReviewId: " " },
    { operator: "0x" + "0".repeat(40) },
    { contracts: {} },
  ])
    expect(() =>
      liveRelease({
        ...settings,
        VERIFIED_MANIFEST_JSON: JSON.stringify({ ...manifest, ...change }),
      }),
    ).toThrow();
  expect(liveRelease(settings)?.operator).toBe(operator);
});
it("limits the key to the isolated signer and does not forward it to web or execution", () => {
  const signer = signerContainerEnvironment(settings);
  expect(signer.OPERATOR_PRIVATE_KEY).toBe(key);
  expect(signer.LIVE_TRADING_ENABLED).toBe("true");
  for (const role of ["web", "engine"] as const) {
    const env = containerEnvironment(settings, role);
    expect(env.OPERATOR_PRIVATE_KEY).toBeUndefined();
    expect(env.LIVE_TRADING_ENABLED).toBe("true");
  }
  expect(() =>
    signerContainerEnvironment({ ...settings, EXECUTION_MODE: "standby" }),
  ).toThrow();
});
it("clears injected key material and validates the operator before use", async () => {
  const env = { OPERATOR_PRIVATE_KEY: key, LIVE_TRADING_ENABLED: "true" };
  expect((await operatorAccount(env, operator))?.address).toBe(operator);
  expect(env.OPERATOR_PRIVATE_KEY).toBeUndefined();
  for (const values of [
    { OPERATOR_PRIVATE_KEY: key },
    {
      OPERATOR_PRIVATE_KEY: key,
      OPERATOR_KEY_FILE: "unused",
      LIVE_TRADING_ENABLED: "true",
    },
    { OPERATOR_PRIVATE_KEY: "invalid", LIVE_TRADING_ENABLED: "true" },
    {
      OPERATOR_PRIVATE_KEY: "0x" + "0".repeat(64),
      LIVE_TRADING_ENABLED: "true",
    },
  ]) {
    await expect(operatorAccount(values, operator)).rejects.toThrow();
    expect(values.OPERATOR_PRIVATE_KEY).toBeUndefined();
  }
  await expect(
    operatorAccount(
      { OPERATOR_PRIVATE_KEY: key, LIVE_TRADING_ENABLED: "true" },
      "0x" + "ab".repeat(20),
    ),
  ).rejects.toThrow("does not match");
});
it("restarts services when mode, credentials or manifest change without storing plaintext settings", async () => {
  const a = await environmentRevision({ token: "secret", mode: "standby" });
  expect(await environmentRevision({ mode: "standby", token: "secret" })).toBe(
    a,
  );
  expect(await environmentRevision({ mode: "live", token: "secret" })).not.toBe(
    a,
  );
  expect(
    await environmentRevision({ mode: "standby", token: "rotated" }),
  ).not.toBe(a);
  expect(a).toMatch(/^[a-f0-9]{64}$/);
});

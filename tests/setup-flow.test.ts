import { expect, it } from "vitest";
import { setupStep, explainBlocker, type SetupState } from "../src/setup-flow";
const ready: SetupState = {
  status: "paused",
  hasWallet: true,
  pending: false,
  health: { status: "ready", walletSetupReady: true },
  wallet: {
    walletVersion: 4,
    policyApproved: true,
    funded: true,
    paused: false,
  },
};
it("explains RPC throttling before generic indexer/signer messages", () => {
  for (const reason of ["On-chain identity verification failed [rate-limit]", "History RPC rate limited; indexer unavailable", "Signer RPC monthly limit"]) {
    expect(explainBlocker(reason)).toContain("restore RPC access");
    expect(explainBlocker(reason)).toContain("adding funds will not fix this");
  }
});
it("never offers activation before permission, funds, unpause and service readiness", () => {
  expect(setupStep(ready).action).toBe("activate");
  expect(setupStep({ ...ready, pending: true }).action).toBe("check");
  expect(setupStep({ ...ready, wallet: null }).action).toBe("check");
  expect(setupStep({ ...ready, walletError: "RPC unavailable" }).action).toBe(
    "check",
  );
  expect(
    setupStep({ ...ready, wallet: { ...ready.wallet, funded: false } }).action,
  ).toBe("fund");
  expect(
    setupStep({ ...ready, wallet: { ...ready.wallet, paused: true } }).action,
  ).toBe("resume-wallet");
  expect(
    setupStep({ ...ready, wallet: { ...ready.wallet, policyApproved: false } })
      .action,
  ).toBe("pause-wallet");
  expect(
    setupStep({
      ...ready,
      wallet: { ...ready.wallet, policyApproved: false, paused: true },
    }).action,
  ).toBe("policy");
  expect(
    setupStep({ ...ready, health: { ...ready.health, status: "blocked" } })
      .action,
  ).toBe("check");
  expect(setupStep({ ...ready, status: "archived" }).action).toBeUndefined();
  expect(setupStep({ ...ready, status: "active" }).action).toBeUndefined();
});
it("keeps legacy permission flow explicit and never treats a failed read as a new wallet", () => {
  expect(
    setupStep({ ...ready, hasWallet: false, wallet: { wallet: null } }).action,
  ).toBe("create-wallet");
  expect(setupStep({ ...ready, hasWallet: false, wallet: null }).action).toBe(
    "check",
  );
  expect(
    setupStep({ ...ready, wallet: { ...ready.wallet, walletVersion: 1 } })
      .action,
  ).toBe("legacy");
});
it("distinguishes the platform gas balance from agent funding", () => {
  expect(
    explainBlocker("The platform network-fee reserve is too low"),
  ).toContain("Do not fund the operator wallet");
  expect(explainBlocker("Indexer is not healthy")).toContain(
    "no changes to agent settings are needed",
  );
});
it("requires migration for shared-gas wallets without requesting another deposit", () => {
  expect(
    setupStep({ ...ready, wallet: { ...ready.wallet, walletVersion: 2 } })
      .action,
  ).toBe("legacy");
});
it("identifies the incompatible v3 contract without asking for more funding or promising automatic recovery", () => {
  for (const status of ["active", "paused", "error"]) {
    const result = setupStep({
      ...ready,
      status,
      error: "Temporary service outage; waiting for verified recovery",
      wallet: { ...ready.wallet, walletVersion: 3 },
    });
    expect(result.title).toBe("Wallet replacement required");
    expect(result.action).toBe("legacy");
    expect(result.text).toContain(
      "Existing funds and withdrawal controls remain available",
    );
  }
});

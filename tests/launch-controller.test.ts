import { expect, it, vi } from "vitest";
import { getContractAddress, keccak256, toHex, type Hex } from "viem";
import { ELYSIUM_LAUNCH_OWNER, LAUNCH_OWNER, launchOwner } from "../shared/verification-policy";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import {
  inspectLaunch,
  prepareLaunchStep,
  requestLaunchSignature,
  validateBundle,
  type LaunchBundle,
  type LaunchRecord,
} from "../src/launch-controller";
function fixture(chainId = 4663, owner = launchOwner(chainId)) {
  const runtime = "0x6001600055" as Hex;
  const payload = {
    owner,
    chainId,
    readyToSign: true,
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    notice: "test only",
    maximumGasCostWei: "1000000",
    upstream: {},
    requests: (chainId === ELYSIUM_CHAIN_ID
      ? ["MontraExecution", "AgentWalletFactory"]
      : ["PonsV4Executor", "PonsV4Quoter", "AgentWalletFactory"]).map(
      (name, i) => ({
        name,
        predictedAddress: getContractAddress({
          from: owner,
          nonce: BigInt(i),
        }),
        calldataHash: keccak256("0x6000"),
        expectedRuntimeCodeHash: keccak256(runtime),
        transaction: {
          from: owner,
          chainId: toHex(chainId),
          nonce: toHex(i),
          value: "0x0",
          data: "0x6000" as Hex,
          gas: "0x100",
          gasPrice: "0x2",
        },
      }),
    ),
  };
  const bundle: LaunchBundle = {
    ...payload,
    bundleId: keccak256(toHex(JSON.stringify(payload))),
  };
  let chain = chainId,
    nonce = 0,
    firstCode = "0x",
    confirmed = false;
  const request = vi.fn(async ({ method, params }: any): Promise<any> => {
    switch (method) {
      case "eth_chainId":
        return toHex(chain);
      case "eth_accounts":
        return [owner];
      case "eth_blockNumber":
        return "0x100";
      case "eth_getCode":
        return params[0] === bundle.requests[0].predictedAddress &&
          (params[1] === "latest" || confirmed)
          ? firstCode
          : "0x";
      case "eth_getTransactionCount":
        return toHex(nonce);
      case "eth_call":
        return runtime;
      case "eth_estimateGas":
        return "0x100";
      case "eth_gasPrice":
        return "0x2";
      case "eth_getBalance":
        return "0x100000";
      case "eth_sendTransaction":
        return `0x${"ab".repeat(32)}`;
      default:
        throw new Error(method);
    }
  });
  return {
    bundle,
    provider: { request },
    request,
    wrongChain: () => {
      chain = 1;
    },
    pending: () => {
      nonce = 1;
    },
    deployed: () => {
      firstCode = runtime;
    },
    confirm: () => {
      confirmed = true;
    },
  };
}
it("binds both Elysium deployments to its designated owner", async () => {
  const f = fixture(ELYSIUM_CHAIN_ID);
  expect(f.bundle.owner).toBe(ELYSIUM_LAUNCH_OWNER);
  expect(f.bundle.requests).toHaveLength(2);
  expect(() => validateBundle(f.bundle)).not.toThrow();
  expect(() => validateBundle(fixture(ELYSIUM_CHAIN_ID, LAUNCH_OWNER).bundle)).toThrow("integrity");
  await expect(inspectLaunch(f.provider, f.bundle)).resolves.toEqual(["missing", "missing"]);
});
it("requires the exact owner, chain, package, nonce and previous confirmed code before signing", async () => {
  const f = fixture();
  validateBundle(f.bundle);
  const tampered = structuredClone(f.bundle);
  tampered.requests[0].transaction.value = "0x1";
  expect(() => validateBundle(tampered)).toThrow("integrity");
  await expect(prepareLaunchStep(f.provider, f.bundle, 1)).rejects.toThrow(
    "previous",
  );
  f.wrongChain();
  await expect(prepareLaunchStep(f.provider, f.bundle, 0)).rejects.toThrow(
    "4663",
  );
  const p = fixture();
  p.pending();
  await expect(prepareLaunchStep(p.provider, p.bundle, 0)).rejects.toThrow(
    "nonce",
  );
  const d = fixture();
  d.deployed();
  expect((await inspectLaunch(d.provider, d.bundle))[0]).toBe("confirming");
  d.confirm();
  expect((await inspectLaunch(d.provider, d.bundle))[0]).toBe("verified");
  expect(
    f.request.mock.calls.some(([a]) => a.method === "eth_sendTransaction"),
  ).toBe(false);
});
it("persists intent before wallet submission, uses checked calldata and blocks duplicate requests", async () => {
  const f = fixture();
  let record: LaunchRecord | null = null;
  const preview = await prepareLaunchStep(f.provider, f.bundle, 0);
  preview.transaction.data = "0xdead";
  const base = f.provider.request;
  f.provider.request = vi.fn(async (args) => {
    if (args.method === "eth_sendTransaction")
      expect(record?.state).toBe("requesting");
    return base(args);
  });
  await requestLaunchSignature(
    f.provider,
    f.bundle,
    0,
    preview,
    () => record,
    (r) => {
      record = r;
    },
  );
  const sent = f.request.mock.calls.find(
    ([a]) => a.method === "eth_sendTransaction",
  )![0].params[0];
  expect(sent.data).toBe("0x6000");
  expect(sent.value).toBe("0x0");
  expect(sent.to).toBeUndefined();
  await expect(
    requestLaunchSignature(
      f.provider,
      f.bundle,
      0,
      preview,
      () => record,
      (r) => {
        record = r;
      },
    ),
  ).rejects.toThrow("already opened");
});
it("retains ambiguous submission state but clears an explicit wallet rejection", async () => {
  for (const error of [new Error("connection lost"), { code: 4001 }]) {
    const f = fixture();
    const preview = await prepareLaunchStep(f.provider, f.bundle, 0);
    let record: LaunchRecord | null = null;
    const base = f.provider.request;
    f.provider.request = vi.fn(async (args) => {
      if (args.method === "eth_sendTransaction") throw error;
      return base(args);
    });
    await expect(
      requestLaunchSignature(
        f.provider,
        f.bundle,
        0,
        preview,
        () => record,
        (r) => {
          record = r;
        },
      ),
    ).rejects.toBe(error);
    expect(record === null).toBe("code" in error);
  }
});

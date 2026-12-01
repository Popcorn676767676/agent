import { getContractAddress, keccak256, toHex, type Hex } from "viem";
import { launchOwner } from "../shared/verification-policy";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import type { WalletProvider } from "./wallet-network";

export type LaunchStep = {
  name: string;
  predictedAddress: string;
  calldataHash: Hex;
  expectedRuntimeCodeHash: Hex;
  transaction: {
    from: string;
    chainId: string;
    nonce: string;
    value: string;
    data: Hex;
    gas: string;
    gasPrice: string;
  };
};
export type LaunchBundle = {
  owner: string;
  chainId: number;
  readyToSign: boolean;
  expiresAt: string;
  bundleId: Hex;
  notice: string;
  maximumGasCostWei: string;
  upstream: Record<string, { address: string; runtimeCodeHash: Hex }>;
  requests: LaunchStep[];
};
const fail = (message: string): never => {
  throw new Error(message);
};

export function validateBundle(bundle: LaunchBundle) {
  const { bundleId, ...payload } = bundle;
  const owner = launchOwner(bundle.chainId);
  const names = bundle.chainId === ELYSIUM_CHAIN_ID
    ? ["MontraExecution", "AgentWalletFactory"]
    : ["PonsV4Executor", "PonsV4Quoter", "AgentWalletFactory"];
  if (
    keccak256(toHex(JSON.stringify(payload))) !== bundleId ||
    bundle.owner !== owner ||
    (bundle.chainId !== 4663 && bundle.chainId !== ELYSIUM_CHAIN_ID) ||
    !bundle.readyToSign ||
    bundle.requests.length !== names.length
  )
    fail("Deployment package failed its integrity check. Do not sign.");
  const first = BigInt(bundle.requests[0].transaction.nonce);
  bundle.requests.forEach((step, i) => {
    const tx = step.transaction;
    if (
      step.name !== names[i] ||
      tx.from !== bundle.owner ||
      Number(tx.chainId) !== bundle.chainId ||
      BigInt(tx.value) !== 0n ||
      "to" in tx ||
      BigInt(tx.nonce) !== first + BigInt(i) ||
      keccak256(tx.data) !== step.calldataHash ||
      getContractAddress({
        from: owner,
        nonce: BigInt(tx.nonce),
      }).toLowerCase() !== step.predictedAddress.toLowerCase()
    )
      fail("Deployment contents do not match the reviewed package.");
  });
}

export async function verifyLaunchAccount(provider: WalletProvider, chainId = 4663) {
  const chain = await provider.request({ method: "eth_chainId" });
  const accounts = await provider.request({ method: "eth_accounts" });
  if (
    Number(chain) !== chainId ||
    accounts[0]?.toLowerCase() !== launchOwner(chainId).toLowerCase()
  )
    fail(`Select ${chainId === ELYSIUM_CHAIN_ID ? "Elysium" : "Robinhood Chain"} ${chainId} and the deployment owner wallet.`);
}

export async function inspectLaunch(
  provider: WalletProvider,
  bundle: LaunchBundle,
) {
  validateBundle(bundle);
  await verifyLaunchAccount(provider, bundle.chainId);
  for (const upstream of Object.values(bundle.upstream)) {
    const code = await provider.request({
      method: "eth_getCode",
      params: [upstream.address, "latest"],
    });
    if (keccak256(code) !== upstream.runtimeCodeHash)
      fail(`${bundle.chainId === ELYSIUM_CHAIN_ID ? "Montra" : "PONS"} contract identity changed. Do not sign.`);
  }
  const head = BigInt(await provider.request({ method: "eth_blockNumber" }));
  const safe = toHex(head > 12n ? head - 12n : 0n);
  const states: ("verified" | "confirming" | "missing")[] = [];
  for (const step of bundle.requests) {
    const code: Hex = await provider.request({
      method: "eth_getCode",
      params: [step.predictedAddress, "latest"],
    });
    if (code === "0x") {
      states.push("missing");
      continue;
    }
    if (keccak256(code) !== step.expectedRuntimeCodeHash)
      fail("Unexpected code at a deployment address. Stop and reconcile.");
    const confirmed: Hex = await provider.request({
      method: "eth_getCode",
      params: [step.predictedAddress, safe],
    });
    states.push(
      confirmed !== "0x" &&
        keccak256(confirmed) === step.expectedRuntimeCodeHash
        ? "verified"
        : "confirming",
    );
  }
  return states;
}

export async function prepareLaunchStep(
  provider: WalletProvider,
  bundle: LaunchBundle,
  index: number,
) {
  if (Date.now() >= Date.parse(bundle.expiresAt))
    fail("Package expired. Request a fresh deployment package.");
  if (!Number.isInteger(index) || index < 0 || index >= bundle.requests.length)
    fail("Invalid deployment step.");
  const states = await inspectLaunch(provider, bundle);
  if (
    states[index] !== "missing" ||
    states.slice(0, index).some((s) => s !== "verified")
  )
    fail(
      "Wait for verification of the previous deployment; never repeat a pending deployment.",
    );
  const step = bundle.requests[index];
  for (const tag of ["latest", "pending"]) {
    const nonce = await provider.request({
      method: "eth_getTransactionCount",
      params: [bundle.owner, tag],
    });
    if (BigInt(nonce) !== BigInt(step.transaction.nonce))
      fail(
        "Owner nonce changed or a transaction is pending. Reconcile before signing.",
      );
  }
  const tx = { ...step.transaction };
  const runtime: Hex = await provider.request({
    method: "eth_call",
    params: [{ from: tx.from, data: tx.data, value: tx.value }, "latest"],
  });
  if (keccak256(runtime) !== step.expectedRuntimeCodeHash)
    fail("Deployment simulation no longer matches the reviewed runtime.");
  const estimate = BigInt(
    await provider.request({
      method: "eth_estimateGas",
      params: [{ from: tx.from, data: tx.data, value: tx.value }],
    }),
  );
  tx.gas = toHex((estimate * 120n) / 100n);
  tx.gasPrice = toHex(
    BigInt(await provider.request({ method: "eth_gasPrice" })) * 2n,
  );
  const maximum = BigInt(tx.gas) * BigInt(tx.gasPrice);
  const balance = BigInt(
    await provider.request({
      method: "eth_getBalance",
      params: [tx.from, "latest"],
    }),
  );
  if (balance < maximum)
    fail(
      `Insufficient ${bundle.chainId === ELYSIUM_CHAIN_ID ? "HYPE on Elysium" : "ETH on Robinhood Chain"} for this deployment (maximum ${maximum} wei).`,
    );
  return {
    transaction: tx,
    maximumGasCostWei: maximum.toString(),
    checkedAt: Date.now(),
  };
}

export type LaunchRecord = {
  state: "requesting" | "submitted";
  hash?: Hex;
  at: string;
};
export async function requestLaunchSignature(
  provider: WalletProvider,
  bundle: LaunchBundle,
  index: number,
  preview: Awaited<ReturnType<typeof prepareLaunchStep>>,
  read: () => LaunchRecord | null,
  write: (record: LaunchRecord | null) => void,
) {
  if (read())
    fail(
      "A signing request was already opened. Reconcile it instead of sending again.",
    );
  if (Date.now() - preview.checkedAt > 120000)
    fail("Preview expired. Check this step again.");
  const current = await prepareLaunchStep(provider, bundle, index);
  if (BigInt(current.maximumGasCostWei) > BigInt(preview.maximumGasCostWei))
    fail("Estimated cost increased. Review a new preview before signing.");
  // Persist BEFORE calling the wallet. A timeout can mean a submitted transaction.
  write({ state: "requesting", at: new Date().toISOString() });
  try {
    await verifyLaunchAccount(provider, bundle.chainId);
    const hash: Hex = await provider.request({
      method: "eth_sendTransaction",
      params: [current.transaction],
    });
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash))
      fail("Wallet returned an invalid hash. Inspect wallet activity.");
    write({ state: "submitted", hash, at: new Date().toISOString() });
    return hash;
  } catch (error: any) {
    if (Number(error?.code) === 4001) write(null); // Explicit rejection only.
    throw error;
  }
}

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  createPublicClient,
  encodeDeployData,
  getContractAddress,
  http,
  keccak256,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { compile } from "./compile-contracts";
import { FACTORY, HOOK, POOL_MANAGER } from "../server/pons";
import { LAUNCH_OWNER } from "../shared/verification-policy";

// Read-only preparation. No wallet client, signing key or broadcast method.
const owner = LAUNCH_OWNER;
let stage = "compile";
try {
  const artifacts = await compile();
  const sources = Object.fromEntries(
    await Promise.all(
      ["AgentWallet.sol", "PonsV4Executor.sol", "PonsV4Quoter.sol"].map(
        async (name) => [
          name,
          createHash("sha256")
            .update(await readFile(`contracts/${name}`))
            .digest("hex"),
        ],
      ),
    ),
  );
  stage = "source-bound fork evidence";
  const fork = JSON.parse(
    await readFile("docs/fork-cancun-result.json", "utf8"),
  );
  if (
    !fork.success ||
    fork.externalTransactionsSubmitted !== false ||
    Object.entries(sources).some(
      ([name, hash]) => fork.sourceSha256[name] !== hash,
    )
  )
    throw new Error("Current contract fork evidence required");
  const review = await readFile("docs/mainnet-contract-review.md", "utf8");
  stage = "RPC identity";
  const url = (await readFile("secrets/pons-rpc-url.txt", "utf8")).trim();
  const client = createPublicClient({
    transport: http(url, { retryCount: 2, timeout: 20000 }),
  });
  if ((await client.getChainId()) !== 4663) throw new Error();
  const upstream = JSON.parse(
    await readFile("config/pons-evidence.json", "utf8"),
  );
  for (const name of ["factory", "memeHook", "poolManager"]) {
    const item = upstream.contracts[name];
    const code = await client.getCode({ address: item.address });
    if (!code || keccak256(code) !== item.runtimeCodeHash) throw new Error();
  }
  stage = "owner nonce";
  const pending = await client.getTransactionCount({
    address: owner,
    blockTag: "pending",
  });
  if (
    pending !==
    (await client.getTransactionCount({ address: owner, blockTag: "latest" }))
  )
    throw new Error("Pending owner transactions");
  const executor = getContractAddress({ from: owner, nonce: BigInt(pending) });
  const definitions: [string, string, unknown[]][] = [
    ["PonsV4Executor.sol", "PonsV4Executor", [FACTORY, POOL_MANAGER, HOOK]],
    ["PonsV4Quoter.sol", "PonsV4Quoter", [POOL_MANAGER, FACTORY, HOOK]],
    ["AgentWallet.sol", "AgentWalletFactory", [FACTORY, executor, 4663]],
  ];
  stage = "deployment simulation";
  const gasPrice = await client.getGasPrice();
  const balance = await client.getBalance({ address: owner });
  const requests = [];
  for (let i = 0; i < definitions.length; i++) {
    const [file, name, args] = definitions[i];
    const contract = artifacts[file][name];
    const data = encodeDeployData({
      abi: contract.abi,
      bytecode: `0x${contract.evm.bytecode.object}`,
      args,
    });
    const estimated = await client.estimateGas({ account: owner, data });
    const simulated = await client.call({ account: owner, data });
    if (!simulated.data || simulated.data === "0x")
      throw new Error("Missing simulated deployment runtime");
    const gas = (estimated * 120n) / 100n;
    requests.push({
      name,
      predictedAddress: getContractAddress({
        from: owner,
        nonce: BigInt(pending + i),
      }),
      transaction: {
        from: owner,
        chainId: "0x1237",
        nonce: toHex(pending + i),
        value: "0x0",
        data,
        gas: toHex(gas),
        gasPrice: toHex(gasPrice * 2n),
      },
      estimatedGas: estimated.toString(),
      maximumGasCostWei: (gas * gasPrice * 2n).toString(),
      calldataHash: keccak256(data as Hex),
      expectedRuntimeCodeHash: keccak256(simulated.data),
    });
  }
  const maximumGasCostWei = requests.reduce(
    (sum, r) => sum + BigInt(r.maximumGasCostWei),
    0n,
  );
  const bundle = {
    observedAt: new Date().toISOString(),
    owner,
    chainId: 4663,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    sources,
    upstream: Object.fromEntries(
      ["factory", "memeHook", "poolManager"].map((name) => [
        name,
        upstream.contracts[name],
      ]),
    ),
    forkEvidence: {
      block: fork.forkBlock,
      hash: fork.forkBlockHash,
      observedAt: fork.observedAt,
    },
    sourceReviewId: "docs/mainnet-contract-review.md",
    sourceReviewHash: createHash("sha256").update(review).digest("hex"),
    mainnetDirectApproval: {
      owner,
      reference: "docs/mainnet-launch.md#owner-decision",
      publicTestnetOmitted: true,
    },
    upstreamVerified: true,
    publicTestnetPassed: false,
    independentReviewPassed: false,
    readyToSign: true,
    notice:
      "Owner-requested direct mainnet deployment, without public-testnet evidence or independent audit. Exact-source local fork and creation simulations passed. Re-prepare after owner nonce or source changes. Sign each deployment separately and verify its confirmed runtime before continuing. No trade permissions, deposits or automatic trading are included.",
    maximumGasCostWei: maximumGasCostWei.toString(),
    ownerBalanceWei: balance.toString(),
    ownerCanCoverEstimate: balance >= maximumGasCostWei,
    requests,
  };
  const bundleId = keccak256(toHex(JSON.stringify(bundle)));
  const output = { ...bundle, bundleId };
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/owner-launch.json",
    JSON.stringify(output, null, 2),
  );
  await mkdir("public/launch", { recursive: true });
  await writeFile(
    "public/launch/owner-launch.json",
    JSON.stringify(output, null, 2),
  );
  console.log(
    JSON.stringify({
      prepared: true,
      transactionsSent: 0,
      requests: requests.map(({ name, predictedAddress, estimatedGas }) => ({
        name,
        predictedAddress,
        estimatedGas,
      })),
      maximumGasCostWei: maximumGasCostWei.toString(),
      ownerCanCoverEstimate: balance >= maximumGasCostWei,
      readyToSign: true,
    }),
  );
} catch {
  console.error(
    `Owner launch preparation failed at ${stage}; no transaction sent and no provider credentials printed.`,
  );
  process.exitCode = 1;
}

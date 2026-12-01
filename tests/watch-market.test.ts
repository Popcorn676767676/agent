import { it, expect } from "vitest";
import { encodeAbiParameters, encodeEventTopics, zeroAddress } from "viem";
import { d1Fixture } from "./d1-fixture";
import { watchMarket, launchTransactionFromRpc } from "../server/watch-market";
import { FACTORY, factoryAbi } from "../server/pons";
const token = "0x1111111111111111111111111111111111111111";
const curve = "0x2222222222222222222222222222222222222222";
const hash = "0x" + "ab".repeat(32);
it("finds token birth with bounded RPC reads and rejects an absent factory event", async () => {
  let reads = 0,
    events = true;
  const client: any = {
    getBlockNumber: async () => 100_000_000n,
    getCode: async ({ blockNumber }: any) => {
      reads++;
      return blockNumber >= 23_456_789n ? "0x1234" : "0x";
    },
    getContractEvents: async (request: any) => {
      expect(request.address).toBe(FACTORY);
      expect(request.args.token).toBe(token);
      expect(request.fromBlock).toBe(23_456_789n);
      expect(request.toBlock).toBe(request.fromBlock);
      return events ? [{ transactionHash: hash }] : [];
    },
  };
  expect(await launchTransactionFromRpc(client, token)).toBe(hash);
  expect(reads).toBeLessThanOrEqual(28);
  events = false;
  await expect(launchTransactionFromRpc(client, token)).rejects.toThrow(
    "unique PONS",
  );
});
it("treats explorer data only as a hint and verifies the canonical factory event before adding an older market", async () => {
  const { db } = await d1Fixture();
  const prior = process.env.MARKET_DATA_MODE;
  process.env.MARKET_DATA_MODE = "live-window";
  try {
    await db.query(
      "INSERT INTO live_checkpoints VALUES('coverage-start',1000,'start')",
    );
    await db.query("INSERT INTO live_checkpoints VALUES('pons',2000,'head')");
    await db.query("INSERT INTO live_chain_blocks VALUES(1000,'start',1000)");
    const event = {
      address: FACTORY,
      topics: encodeEventTopics({
        abi: factoryAbi,
        eventName: "TokenLaunched",
        args: { token, curve, deployer: zeroAddress },
      }),
      data: encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }, { type: "uint256" }],
        [zeroAddress, 1n, 1n],
      ),
    };
    let canonical = false,
      logs: any[] = [event];
    const client: any = {
      getChainId: async () => 4663,
      readContract: async () => ({
        exists: true,
        token,
        curve,
        pairToken: zeroAddress,
      }),
      getTransactionReceipt: async () => ({
        status: "success",
        blockNumber: 50n,
        blockHash: "birth",
        logs,
      }),
      getBlockNumber: async () => 2012n,
      getCode: async ({ blockNumber }: any) =>
        blockNumber >= 50n ? "0x1234" : "0x",
      getContractEvents: async () => [{ transactionHash: hash }],
      getBlock: async () => ({
        hash: canonical ? "birth" : "other",
        timestamp: 50n,
      }),
    };
    const explorer: any = async () =>
      Response.json({ creation_transaction_hash: hash });
    await expect(watchMarket(db, client, token, explorer)).rejects.toThrow(
      "canonical",
    );
    canonical = true;
    logs = [{ ...event, address: curve }];
    await expect(watchMarket(db, client, token, explorer)).rejects.toThrow(
      "no matching",
    );
    expect((await db.query("SELECT * FROM live_markets")).rows).toHaveLength(0);
    logs = [event];
    const unavailable: any = async () =>
      new Response("Unavailable", { status: 403 });
    const result = await watchMarket(db, client, token, unavailable);
    expect(result.completeTransferHistory).toBe(false);
    expect(result.launched_at).toBe(50);
    expect((await db.query("SELECT * FROM live_markets")).rows).toHaveLength(1);
    expect((await db.query("SELECT * FROM markets")).rows).toHaveLength(0);
  } finally {
    if (prior === undefined) delete process.env.MARKET_DATA_MODE;
    else process.env.MARKET_DATA_MODE = prior;
    await db.close();
  }
});

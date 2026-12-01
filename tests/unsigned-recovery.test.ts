import { it, expect, vi, afterEach } from "vitest";
import { encodeFunctionData } from "viem";
import { d1Fixture } from "./d1-fixture";
import { recoverUncertain } from "../server/recovery";
import { walletAbi } from "../server/pons";
vi.mock("../server/pons", async (original) => ({
  ...(await original<typeof import("../server/pons")>()),
  loadManifest: async () => ({ operator: "0x" + "ab".repeat(20) }),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it.each(["expired", "future", "unavailable", "signed-race"])(
  "reconciles unsigned requests safely: %s",
  async (scenario) => {
    const { db } = await d1Fixture();
    vi.stubEnv("LIVE_TRADING_ENABLED", "true");
    vi.stubEnv("SIGNER_URL", "https://signer.test");
    vi.stubEnv("SIGNER_AUTH_TOKEN", "s".repeat(40));
    const data = encodeFunctionData({
      abi: walletAbi,
      functionName: "trade",
      args: [
        `0x${"ab".repeat(20)}`,
        true,
        1n,
        1n,
        BigInt(
          Math.floor(Date.now() / 1000) + (scenario === "future" ? 100 : -100),
        ),
        0n,
        `0x${"00".repeat(32)}`,
      ],
    });
    try {
      await db.query(
        "INSERT INTO agents(id,owner,profile,config,status) VALUES('a','owner','{}','{}','error')",
      );
      await db.query(
        "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('t','a',1,'agent:1:0','token','buy','signing',$1)",
        [JSON.stringify({ data })],
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (scenario === "signed-race")
            await db.query(
              "INSERT INTO signer_requests(idempotency_key,digest,raw_tx,hash) VALUES('agent:1:0','digest','not-disclosed','hash')",
            );
          return Response.json(
            { status: "not_signed" },
            { status: scenario === "unavailable" ? 503 : 200 },
          );
        }),
      );
      const broadcast = vi.fn();
      await recoverUncertain(db, {
        client: { sendRawTransaction: broadcast },
      } as any);
      expect(
        (await db.query("SELECT status FROM transactions WHERE id='t'")).rows[0]
          .status,
      ).toBe(scenario === "expired" ? "expired" : "signing");
      expect(broadcast).not.toHaveBeenCalled();
      expect(
        (await db.query("SELECT status FROM agents WHERE id='a'")).rows[0]
          .status,
      ).toBe("error");
    } finally {
      await db.close();
    }
  },
);

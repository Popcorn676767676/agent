import { expect, it, vi } from "vitest";
import {
  ensureElysiumNetwork,
  ELYSIUM_NETWORK,
} from "../src/wallet-network";

it("does not prompt when the target network is already selected", async () => {
  const request = vi.fn().mockResolvedValue("0x1863d");
  await ensureElysiumNetwork({ request });
  expect(request).toHaveBeenCalledTimes(1);
});

it("switches an existing network and verifies the wallet's actual chain", async () => {
  let chain = "0x1";
  const request = vi.fn(async ({ method, params }) => {
    if (method === "eth_chainId") return chain;
    expect(method).toBe("wallet_switchEthereumChain");
    expect(params).toEqual([{ chainId: "0x1863d" }]);
    chain = "0x1863d";
  });
  await ensureElysiumNetwork({ request });
  expect(request).toHaveBeenCalledTimes(3);
});

it("adds an unknown network with official metadata, then selects it", async () => {
  let known = false,
    chain = "0x1";
  const request = vi.fn(async ({ method, params }) => {
    if (method === "eth_chainId") return chain;
    if (method === "wallet_addEthereumChain") {
      expect(params).toEqual([ELYSIUM_NETWORK]);
      known = true;
    } else {
      if (!known) throw { code: 4902 };
      chain = "0x1863d";
    }
  });
  await ensureElysiumNetwork({ request });
  expect(chain).toBe("0x1863d");
});

it.each([
  [4001, "Network change cancelled"],
  [-32002, "already pending"],
  [4200, "could not switch networks"],
])(
  "handles wallet error %s without requesting a signature",
  async (code, message) => {
    const methods: string[] = [];
    await expect(
      ensureElysiumNetwork({
        request: async ({ method }) => {
          methods.push(method);
          if (method === "eth_chainId") return "0x1";
          throw { code };
        },
      }),
    ).rejects.toThrow(String(message));
    expect(methods).toEqual(["eth_chainId", "wallet_switchEthereumChain"]);
  },
);

it("rejects a wallet that acknowledges switching but remains on the wrong chain", async () => {
  await expect(
    ensureElysiumNetwork({
      request: async ({ method }) => (method === "eth_chainId" ? "0x1" : null),
    }),
  ).rejects.toThrow("Wrong network");
});

import assert from "node:assert/strict";
import { request } from "node:https";
import { randomUUID } from "node:crypto";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DEFAULT_CONFIG } from "../shared/config";
import { ELYSIUM_CHAIN_ID } from "../shared/network";

const origin = new URL(process.argv[2] || "https://127.0.0.1:8794");
assert.equal(origin.protocol, "https:");
assert.equal(origin.hostname, "127.0.0.1", "Use the local Workers proof only");

const account = privateKeyToAccount(generatePrivateKey());
async function call(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new Promise<{ status: number; data: any; cookies: string[] }>(
    (resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        new URL(path, origin),
        {
          method,
          // Wrangler's local HTTPS listener has a self-signed certificate.
          rejectUnauthorized: false,
          timeout: 10000,
          headers: {
            origin: origin.origin,
            ...(data && {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(data)),
            }),
            ...headers,
          },
        },
        (reply) => {
          let text = "";
          reply.setEncoding("utf8");
          reply.on("data", (chunk) => {
            text += chunk;
          });
          reply.on("error", reject);
          reply.on("end", () => {
            try {
              resolve({
                status: reply.statusCode!,
                data: JSON.parse(text),
                cookies: reply.headers["set-cookie"] || [],
              });
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error("Local Worker timed out")));
      req.on("error", reject);
      req.end(data);
    },
  );
}

assert.equal((await call("/api/livez")).data.status, "ok");
assert.equal(
  (await call("/api/platform")).data.verifiedDeployments.contracts.length,
  2,
);
const login = await call("/api/auth/challenge", "POST", {
  address: account.address,
  chainId: ELYSIUM_CHAIN_ID,
});
assert.equal(login.status, 200);
const signature = await account.signMessage({ message: login.data.message });
const session = await call("/api/auth/verify", "POST", {
  nonce: login.data.nonce,
  signature,
});
assert.equal(session.status, 200);
assert.equal(session.data.owner, account.address.toLowerCase());
assert.match(session.cookies[0], /HttpOnly.*Secure.*SameSite=Strict/i);
assert.equal(
  (
    await call("/api/auth/verify", "POST", {
      nonce: login.data.nonce,
      signature,
    })
  ).status,
  400,
);
const auth = {
  cookie: session.cookies[0].split(";")[0],
  "x-csrf-token": session.data.csrf,
};
const payload = {
  profile: {
    name: "Local execution proof",
    description: "Test",
    avatar: "lime",
  },
  config: DEFAULT_CONFIG,
};
const idempotency = { ...auth, "x-idempotency-key": randomUUID() };
assert.equal(
  (
    await call("/api/agents", "POST", payload, {
      ...idempotency,
      origin: "https://another.example",
    })
  ).status,
  403,
);
assert.equal(
  (await call("/api/agents", "POST", payload, { cookie: auth.cookie })).status,
  403,
);
const created = await call("/api/agents", "POST", payload, idempotency);
assert.equal(created.status, 201, JSON.stringify(created.data));
assert.equal(
  (await call("/api/agents", "POST", payload, idempotency)).data.id,
  created.data.id,
);
const id = created.data.id;
assert.equal(
  (await call(`/api/agents/${id}`, "GET", undefined, auth)).data.agent.id,
  id,
);
assert.equal((await call(`/api/agents/${id}`)).status, 401);
assert.equal(
  (
    await call(
      `/api/agents/${id}/preview`,
      "POST",
      { action: "create-wallet" },
      auth,
    )
  ).status,
  400,
);
assert.equal(
  (await call(`/api/agents/${id}/action`, "POST", { action: "activate" }, auth))
    .status,
  400,
);
assert.equal((await call("/api/health")).data.status, "blocked");
assert.equal(
  (await call("/api/auth/logout", "POST", undefined, auth)).status,
  200,
);
assert.equal(
  (await call(`/api/agents/${id}`, "GET", undefined, auth)).status,
  401,
);
console.log(
  "Local Workers: wallet login, origin and CSRF checks, nonce replay rejection, idempotent agent creation, D1 persistence, protected wallet setup and logout verified.",
);

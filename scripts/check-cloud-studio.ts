import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DEFAULT_CONFIG } from "../shared/config";

// Creates one clearly labelled, archived configuration for an ephemeral test owner.
// No transaction signing, wallet funds or spending permissions are used.
const origin = "https://loopi-studio.loopi-agent-studio.workers.dev";
const account = privateKeyToAccount(generatePrivateKey());
let cookie = "", csrf = "";
async function call(path: string, method = "GET", body?: unknown, extra = {}) {
  const response = await fetch(origin + "/api" + path, {
    method,
    headers: { origin, "content-type": "application/json", cookie, "x-csrf-token": csrf, ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json() as any;
  return { response, data };
}
const health = await call("/health");
assert.equal(health.data.deployment, "cloud-studio");
assert.equal(health.data.capabilities.walletLogin, true);
assert.equal(health.data.capabilities.trading, false);
const challenge = await call("/auth/challenge", "POST", { address: account.address, chainId: 4663 });
assert.equal(challenge.response.status, 200);
assert.ok(challenge.data.message.includes(`URI: ${origin}`));
const signed = { nonce: challenge.data.nonce, signature: await account.signMessage({ message: challenge.data.message }) };
const login = await call("/auth/verify", "POST", signed);
assert.equal(login.response.status, 200);
cookie = login.response.headers.get("set-cookie")!.split(";")[0];
csrf = login.data.csrf;
assert.equal((await call("/auth/verify", "POST", signed)).response.status, 401);
assert.equal((await call("/session")).data.owner, account.address.toLowerCase());
const payload = { profile: { name: "Deployment verification", description: "Automated deployment check; no funds or trading.", avatar: "lime" }, config: DEFAULT_CONFIG };
const key = { "x-idempotency-key": crypto.randomUUID() };
const saved = await call("/agents", "POST", payload, key);
assert.equal(saved.response.status, 201);
assert.equal(saved.data.wallet, null);
const id = saved.data.id;
try {
  assert.equal((await call("/agents", "POST", payload, key)).data.id, id);
  assert.ok((await call("/agents")).data.some((a: any) => a.id === id));
  const edited = await call(`/agents/${id}`, "PUT", { ...payload, version: 1 });
  assert.equal(edited.response.status, 200);
  assert.equal(edited.data.version, 2);
  assert.equal((await call(`/agents/${id}`)).data.agent.version, 2);
  assert.equal((await call(`/agents/${id}/action`, "POST", { action: "activate" })).response.status, 409);
  assert.equal((await call(`/agents/${id}`, "GET", undefined, { cookie: "" })).response.status, 401);
} finally {
  assert.equal((await call(`/agents/${id}/action`, "POST", { action: "archive" })).response.status, 200);
  assert.equal((await call("/auth/logout", "POST", {})).response.status, 200);
}
assert.equal((await call("/session")).data.owner, null);
console.log(JSON.stringify({ passed: true, origin, checks: ["D1 health", "real signature login", "replay rejection", "session persistence", "idempotent save", "versioned edit", "reload", "unauthenticated isolation", "live activation blocked", "archive", "logout"] }, null, 2));

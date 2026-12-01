import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DEFAULT_CONFIG } from "../shared/config";
import selfFundedWallet from "../config/self-funded-wallet.json";

// An unfunded, ephemeral identity signs login messages only. The single test
// configuration is archived; no on-chain permissions or transactions are used.
const origin =
  process.env.CHECK_ORIGIN || "https://loopi.loopi-agent-studio.workers.dev";
const endpoint = process.env.CHECK_ENDPOINT || origin;
assert.ok(["https://loopi.loopi-agent-studio.workers.dev"].includes(origin));
assert.ok(endpoint === origin || endpoint === "http://127.0.0.1:3301");
const account = privateKeyToAccount(generatePrivateKey());
let cookie = "",
  csrf = "",
  agentId = "",
  stage = "health";
async function call(path: string, method = "GET", body?: unknown, extra = {}) {
  const response = await fetch(endpoint + "/api" + path, {
    method,
    headers: {
      origin,
      "content-type": "application/json",
      cookie,
      "x-csrf-token": csrf,
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  return { response, data: (await response.json()) as any };
}
try {
  assert.equal((await call("/livez")).data.status, "ok");
  const health = await call("/health");
  if (process.env.EXPECT_D1 === "true")
    assert.equal(health.data.storage, "cloudflare-d1");
  if (process.env.EXPECT_LIVE === "true") {
    assert.equal(health.data.walletSetupReady, true);
    assert.equal(health.data.marketDataMode, "live-window");
    assert.ok(
      !health.data.blockers.includes(
        "Real-fund signing is disabled by default",
      ),
    );
    assert.ok(
      !health.data.blockers.includes(
        "Current market coverage is not synchronized",
      ),
    );
    for (const service of ["signer", "indexer", "worker"]) {
      const observation = health.data.services.find(
        (s: any) => s.service === service,
      );
      assert.equal(observation?.ok, true);
      assert.ok(
        Date.now() - new Date(observation.updated_at).getTime() < 60000,
      );
    }
  } else {
    assert.equal(health.data.status, "blocked");
    assert.ok(
      health.data.blockers.includes("Real-fund signing is disabled by default"),
    );
  }
  stage = "login";
  const challenge = await call("/auth/challenge", "POST", {
    address: account.address,
    chainId: 4663,
  });
  assert.equal(challenge.response.status, 200);
  assert.ok(challenge.data.message.includes(`URI: ${origin}`));
  const signed = {
    nonce: challenge.data.nonce,
    signature: await account.signMessage({ message: challenge.data.message }),
  };
  const login = await call("/auth/verify", "POST", signed);
  assert.equal(login.response.status, 200);
  const setCookie = login.response.headers.get("set-cookie")!;
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Strict/i);
  cookie = setCookie.split(";")[0];
  csrf = login.data.csrf;
  assert.equal(
    (await call("/auth/verify", "POST", signed)).response.status,
    400,
  );
  assert.equal(
    (await call("/session")).data.owner,
    account.address.toLowerCase(),
  );
  stage = "save-and-isolation";
  const payload = {
    profile: {
      name: "Execution deployment check",
      description: "Automated hosting verification; no funds or trading.",
      avatar: "lime",
    },
    config: DEFAULT_CONFIG,
  };
  const key = { "x-idempotency-key": crypto.randomUUID() };
  assert.equal(
    (await call("/agents", "POST", payload, { "x-csrf-token": "invalid" }))
      .response.status,
    403,
  );
  const saved = await call("/agents", "POST", payload, key);
  assert.equal(saved.response.status, 201);
  agentId = saved.data.id;
  assert.equal(saved.data.wallet, null);
  assert.equal((await call("/agents", "POST", payload, key)).data.id, agentId);
  assert.equal(
    (await call(`/agents/${agentId}`, "GET", undefined, { cookie: "" }))
      .response.status,
    401,
  );
  stage = "versioned-edit-and-disabled-execution";
  const edited = await call(`/agents/${agentId}`, "PUT", {
    ...payload,
    version: 1,
  });
  assert.equal(edited.data.version, 2);
  assert.equal(
    (await call(`/agents/${agentId}`, "PUT", { ...payload, version: 1 }))
      .response.status,
    400,
  );
  assert.equal((await call(`/agents/${agentId}`)).data.agent.version, 2);
  if (process.env.EXPECT_SELF_FUNDED === "true") {
    stage = "self-funded-preview";
    const platform = await call("/platform");
    assert.equal(platform.data.gasPayment, "agent-deposit");
    assert.equal(platform.data.sharedReserveRequired, false);
    const preview = await call(`/agents/${agentId}/preview`, "POST", {
      action: "create-wallet",
    });
    if (preview.response.status === 200) {
      assert.ok(preview.data.data.startsWith(selfFundedWallet.bytecode));
      assert.equal(BigInt(preview.data.value), 0n);
    } else {
      // This ephemeral owner intentionally has zero ETH. Owner-fee estimation
      // now rejects that balance; verify it used the exact current creation code
      // in the RPC estimation arguments rather than treating any 400 as success.
      assert.equal(preview.response.status, 400);
      assert.match(preview.data.error, /total cost.*exceeds the balance/);
      assert.ok(preview.data.error.includes(selfFundedWallet.bytecode), "Expected current creation bytecode in the rejected estimation");
    }
  }
  const activated = await call(`/agents/${agentId}/action`, "POST", {
    action: "activate",
  });
  assert.equal(activated.response.status, 400);
  if (process.env.EXPECT_LIVE === "true")
    assert.match(
      activated.data.error,
      /wallet|reserve|fund|permission|not healthy|synchronized/i,
    );
  else
    assert.ok(activated.data.error.includes("Real-fund signing is disabled"));
  stage = "archive-and-logout";
  assert.equal(
    (await call(`/agents/${agentId}/action`, "POST", { action: "archive" }))
      .response.status,
    200,
  );
  agentId = "";
  assert.equal((await call("/auth/logout", "POST", {})).response.status, 200);
  assert.equal((await call("/session")).data.owner, null);
  cookie = "";
  const report = {
    observedAt: new Date().toISOString(),
    origin,
    endpoint,
    passed: true,
    checks: [
      ...(process.env.EXPECT_SELF_FUNDED === "true"
        ? [
            "agent-deposit gas with no shared reserve",
            "exact current self-funded creation bytecode verified during estimation without a transaction",
          ]
        : []),
      "database liveness",
      process.env.EXPECT_LIVE === "true"
        ? "live infrastructure verified; unfunded agent activation rejected"
        : "live signing disabled",
      "real login signature",
      "secure cookie",
      "replay rejection",
      "session persistence",
      "CSRF",
      "idempotent save",
      "unauthenticated isolation",
      "versioned edit",
      "stale edit rejected",
      "activation blocked",
      "archive",
      "logout",
    ],
  };
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    endpoint === origin
      ? "artifacts/execution-deployment.json"
      : "artifacts/container-smoke.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error(
    `Execution deployment check failed at ${stage}. Credentials and signatures were not logged.`,
  );
  process.exitCode = 1;
} finally {
  if (agentId)
    await call(`/agents/${agentId}/action`, "POST", {
      action: "archive",
    }).catch(() => {});
  if (cookie) await call("/auth/logout", "POST", {}).catch(() => {});
}

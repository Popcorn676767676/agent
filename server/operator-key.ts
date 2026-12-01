import { readFile } from "node:fs/promises";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

// Only the isolated signer receives the Cloudflare encrypted secret. Remove the
// environment entry before constructing servers or making any network request.
// A mounted file remains supported for other orchestrators.
export async function operatorAccount(
  env: NodeJS.ProcessEnv,
  expected?: string,
) {
  const secret = env.OPERATOR_PRIVATE_KEY;
  delete env.OPERATOR_PRIVATE_KEY;
  if (env.LIVE_TRADING_ENABLED !== "true") {
    if (secret || env.OPERATOR_KEY_FILE)
      throw new Error("Standby signer must be keyless");
    return null;
  }
  if (!expected || Boolean(secret) === Boolean(env.OPERATOR_KEY_FILE))
    throw new Error(
      "Live signer requires exactly one private key source and verified operator identity",
    );
  let material: string;
  try {
    material = (
      secret || (await readFile(env.OPERATOR_KEY_FILE!, "utf8"))
    ).trim();
  } catch {
    throw new Error("Cannot read operator secret");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(material))
    throw new Error("Invalid operator secret format");
  let account: ReturnType<typeof privateKeyToAccount>;
  try {
    account = privateKeyToAccount(material as Hex);
  } catch {
    throw new Error("Invalid operator secret");
  }
  if (account.address.toLowerCase() !== expected.toLowerCase())
    throw new Error("Operator key does not match the verified deployment");
  return account;
}

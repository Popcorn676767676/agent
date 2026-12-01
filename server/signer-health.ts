import { heartbeat, type DB } from "./db";
import { safeSignerUrl } from "./launch-checks";
import { loadManifest } from "./pons";

export async function observeSigner(db: DB, request = fetch) {
  try {
    const manifest = await loadManifest();
    if (
      !manifest ||
      !safeSignerUrl(process.env.SIGNER_URL, process.env.SIGNER_TRANSPORT) ||
      (process.env.SIGNER_AUTH_TOKEN?.length || 0) < 32
    )
      throw new Error();
    const response = await request(
      process.env.SIGNER_URL!.replace(/\/$/, "") + "/v1/health",
      {
        headers: { authorization: `Bearer ${process.env.SIGNER_AUTH_TOKEN}` },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const value = (await response.json()) as any;
    if (
      value.chainId !== manifest.chainId ||
      value.signingEnabled !== true ||
      value.selfFundedSigning !== true ||
      value.operator?.toLowerCase() !== manifest.operator.toLowerCase()
    )
      throw new Error();
    await heartbeat(
      db,
      "signer",
      true,
      JSON.stringify({
        chainId: manifest.chainId,
        operator: manifest.operator,
        signingEnabled: true,
        selfFundedSigning: true,
      }),
    );
    return true;
  } catch {
    await heartbeat(
      db,
      "signer",
      false,
      "Signer identity or signing availability could not be verified",
    );
    return false;
  }
}

// Keep useful diagnostics without storing provider URLs, signed payloads or keys.
function failureReason(message: unknown, code?: number): string {
  if (code === -32502) return "account validation violates bundler rules";
  if (typeof message !== "string") return "request failed";
  if (/already known/i.test(message))
    return "operation is already known to the bundler";
  if (/gas.*efficiency|efficiency.*gas/i.test(message))
    return "operation gas limit efficiency is below the bundler requirement";
  if (/preVerificationGas/i.test(message))
    return "operation pre-verification gas is insufficient";
  const aa = message.match(/\bAA[0-9]{2}\b/)?.[0];
  if (aa) return `account validation failed (${aa})`;
  if (/priority.?fee|maxFeePerGas|fee.*low|underpriced/i.test(message))
    return "operation fee is below the bundler requirement";
  if (/insufficient|prefund/i.test(message))
    return "insufficient account prefund";
  if (/expired|validUntil|time.?range/i.test(message))
    return "operation validity window rejected";
  if (/nonce/i.test(message)) return "operation nonce rejected";
  if (/signature/i.test(message)) return "operation signature rejected";
  return "request failed";
}
export class BundlerFailure extends Error {
  readonly alreadyKnown: boolean;
  constructor(
    public status: number,
    public code?: number,
    message?: unknown,
    data?: unknown,
  ) {
    super(
      `Self-funded transaction service: ${failureReason(message, code)} (HTTP ${status}${code === undefined ? "" : `, RPC ${code}`})${safeRevert(data)}`,
    );
    this.alreadyKnown =
      code === -32602 &&
      typeof message === "string" &&
      /^already known$/i.test(message.trim());
  }
}
function safeRevert(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const value = (data as { revertData?: unknown }).revertData;
  return typeof value === "string" &&
    /^0x[0-9a-f]{8}(?:[0-9a-f]{64})*$/i.test(value)
    ? `; revert selector ${value.slice(0, 10)}`
    : "";
}
// Never configure sponsorship: each account pays its own EntryPoint prefund.
export function bundlerConfigured() {
  try {
    bundlerProvider();
    const url = new URL(process.env.AGENT_BUNDLER_URL || "");
    return (
      url.protocol === "https:" && !url.username && !url.password && !url.hash
    );
  } catch {
    return false;
  }
}
function bundlerProvider() {
  const provider = process.env.AGENT_BUNDLER_PROVIDER || "rundler";
  if (provider !== "rundler" && provider !== "pimlico")
    throw new Error("Unsupported self-funded transaction service provider");
  return provider;
}

// Public Pimlico permits 20 requests/minute/IP. The engine is the only bundler
// caller. Space admission (including submissions) without retrying or caching
// operations. A provider error still goes through durable reconciliation.
export function createBundlerAdmission(
  spacing: number,
  pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  now = Date.now,
) {
  let next = 0;
  let queue = Promise.resolve();
  return () => {
    const slot = queue.then(async () => {
      while (next > now()) await pause(next - now());
      next = now() + spacing;
    });
    queue = slot.catch(() => {});
    return slot;
  };
}
const publicAdmission = createBundlerAdmission(3500);
export async function bundlerRpc(
  method: string,
  params: unknown[],
  request = fetch,
): Promise<any> {
  if (!bundlerConfigured())
    throw new Error("Self-funded transaction service is not configured");
  const endpoint = process.env.AGENT_BUNDLER_URL!;
  if (new URL(endpoint).hostname === "public.pimlico.io")
    await publicAdmission();
  try {
    const response = await request(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    const result = (await response.json().catch(() => null)) as any;
    if (!response.ok || !result || result.error || !("result" in result))
      throw new BundlerFailure(
        response.status,
        Number.isInteger(result?.error?.code) ? result.error.code : undefined,
        result?.error?.message,
        result?.error?.data,
      );
    return result.result;
  } catch (error) {
    if (error instanceof BundlerFailure) throw error;
    throw new Error(
      "Self-funded transaction service is unavailable; check the saved operation before retrying",
    );
  }
}

export async function bundlerFees() {
  // Ordinary eth_estimateFeesPerGas may return a zero tip on this chain.
  // Use the selected bundler's inclusion fees; never fall back to node fees.
  const provider = bundlerProvider();
  const result = await bundlerRpc(
    provider === "pimlico"
      ? "pimlico_getUserOperationGasPrice"
      : "rundler_getUserOperationGasPrice",
    [],
  );
  const fees = provider === "pimlico" ? result?.fast : result?.suggested;
  const max = fees?.maxFeePerGas;
  const tip = fees?.maxPriorityFeePerGas;
  if (
    ![max, tip].every(
      (value) => typeof value === "string" && /^0x[0-9a-f]+$/i.test(value),
    )
  )
    throw new Error("Invalid bundler fee estimate");
  const maxFeePerGas = BigInt(max),
    maxPriorityFeePerGas = BigInt(tip);
  if (
    maxPriorityFeePerGas <= 0n ||
    maxFeePerGas < maxPriorityFeePerGas ||
    maxFeePerGas >= 2n ** 128n
  )
    throw new Error("Invalid bundler fee estimate");
  return { maxFeePerGas, maxPriorityFeePerGas };
}

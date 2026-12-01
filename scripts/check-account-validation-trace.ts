import assert from "node:assert/strict";

// Scoped to this already-deployed, unstaked account: no factory or paymaster.
// ERC-7562 OP-011/012/031/041/054/061/080 and STO-010. Only own storage,
// ecrecover and the permitted empty EntryPoint prefund call may be reached.
// This is a regression gate, not a provider mempool or reputation simulation.
export function checkAccountValidationTrace(trace: any, entryPoint: string) {
  assert.equal(trace.failed, false, "validation reverted");
  const logs = trace.structLogs;
  assert(logs?.length, "missing EVM trace");
  const depth = logs[0].depth;
  const blocked = new Set([
    "ORIGIN",
    "GASPRICE",
    "BLOCKHASH",
    "COINBASE",
    "TIMESTAMP",
    "NUMBER",
    "PREVRANDAO",
    "DIFFICULTY",
    "GASLIMIT",
    "BASEFEE",
    "BLOBHASH",
    "BLOBBASEFEE",
    "SETCODEFROM",
    "CREATE",
    "CREATE2",
    "INVALID",
    "SELFDESTRUCT",
    "BALANCE",
    "SELFBALANCE",
    "DELEGATECALL",
    "CALLCODE",
    "EXTCODEHASH",
    "EXTCODECOPY",
    "EXTCODESIZE",
  ]);
  const counts: Record<string, number> = {};
  for (let i = 0; i < logs.length; i++) {
    const step = logs[i];
    if (step.depth !== depth) continue; // EntryPoint fallback only; verified below.
    counts[step.op] = (counts[step.op] || 0) + 1;
    assert(!blocked.has(step.op), `forbidden validation opcode: ${step.op}`);
    if (step.op === "GAS")
      assert(
        ["CALL", "STATICCALL"].includes(logs[i + 1]?.op),
        "GAS must immediately feed a call",
      );
    if (step.op === "CALL" || step.op === "STATICCALL") {
      const word = (n: number) =>
        BigInt(`0x${step.stack.at(-n).replace(/^0x/, "")}`);
      const target = word(2);
      if (step.op === "STATICCALL")
        assert.equal(
          target,
          1n,
          "only ecrecover may be read during validation",
        );
      else {
        assert.equal(
          target,
          BigInt(entryPoint),
          "prefund must go to EntryPoint",
        );
        assert.equal(
          word(5),
          0n,
          "only the empty EntryPoint fallback is allowed",
        );
      }
    }
  }
  return counts;
}

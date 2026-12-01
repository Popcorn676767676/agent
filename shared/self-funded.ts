import { parseAbi, type Hex } from "viem";
import {
  entryPoint07Address,
  getUserOperationHash,
} from "viem/account-abstraction";
import { z } from "zod";

export const AGENT_ENTRY_POINT = entryPoint07Address;
export const selfFundedAbi = parseAbi([
  "function entryPoint() view returns(address)",
  "function maxGasWei() view returns(uint256)",
  "function withdrawAllETH()",
]);
export const entryPointAbi = parseAbi([
  "function getNonce(address sender,uint192 key) view returns(uint256)",
  "function balanceOf(address account) view returns(uint256)",
  "event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)",
]);
const quantity = z
  .string()
  .regex(/^0x[0-9a-fA-F]+$/)
  .refine((v) => BigInt(v) < 2n ** 128n);
export const operationSchema = z
  .object({
    sender: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    nonce: z.string().regex(/^0x[0-9a-fA-F]+$/),
    callData: z.string().regex(/^0x[0-9a-fA-F]+$/),
    callGasLimit: quantity,
    verificationGasLimit: quantity,
    preVerificationGas: quantity,
    maxFeePerGas: quantity,
    maxPriorityFeePerGas: quantity,
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  })
  .strict();
export type AgentOperation = z.infer<typeof operationSchema>;
export function decodedOperation(value: AgentOperation) {
  const op = operationSchema.parse(value);
  return {
    ...op,
    sender: op.sender as Hex,
    callData: op.callData as Hex,
    signature: op.signature as Hex,
    nonce: BigInt(op.nonce),
    callGasLimit: BigInt(op.callGasLimit),
    verificationGasLimit: BigInt(op.verificationGasLimit),
    preVerificationGas: BigInt(op.preVerificationGas),
    maxFeePerGas: BigInt(op.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(op.maxPriorityFeePerGas),
  };
}
export function operationHash(op: AgentOperation, chainId = 4663) {
  return getUserOperationHash({
    userOperation: decodedOperation(op),
    entryPointAddress: AGENT_ENTRY_POINT,
    entryPointVersion: "0.7",
    chainId,
  });
}
export function operationCost(value: AgentOperation) {
  const op = decodedOperation(value);
  if (
    op.maxFeePerGas <= 0n ||
    op.maxPriorityFeePerGas > op.maxFeePerGas ||
    op.callGasLimit <= 0n ||
    op.verificationGasLimit <= 0n
  )
    throw new Error("Invalid agent gas limits");
  return (
    (op.callGasLimit + op.verificationGasLimit + op.preVerificationGas) *
    op.maxFeePerGas
  );
}

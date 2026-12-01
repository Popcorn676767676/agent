import { keccak256, toHex } from "viem";
import { canonical } from "../shared/canonical";

export const configHash = (config: unknown) =>
  keccak256(toHex(canonical(config)));

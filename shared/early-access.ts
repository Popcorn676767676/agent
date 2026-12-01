import { z } from "zod";
import { isAddress, zeroAddress } from "viem";

// Public studio access is open; wallet authentication still protects saved data.
export const EARLY_ACCESS_ENABLED = false;
export const earlyAccessInput = z.object({
  wallet: z.string().trim().refine(
    (value) => isAddress(value) && value.toLowerCase() !== zeroAddress,
    "Enter a valid wallet address (0x followed by 40 hexadecimal characters).",
  ).transform((value) => value.toLowerCase()),
}).strict();

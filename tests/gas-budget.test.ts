import { it, expect } from "vitest";
import { boundedGas } from "../server/gas-budget";
it("adds a rounded 20% execution margin without raising the owner gas budget", () => {
  expect(boundedGas(100n, 2n, 1000n)).toBe(120n);
  expect(boundedGas(101n, 2n, 1000n)).toBe(122n);
  expect(boundedGas(100n, 2n, 210n)).toBe(105n);
  expect(boundedGas(100n, 2n, 200n)).toBe(100n);
  expect(() => boundedGas(100n, 2n, 199n)).toThrow("configured maximum");
  expect(() => boundedGas(100n, 0n, 200n)).toThrow();
});

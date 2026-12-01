import { vi } from "vitest";
vi.mock("../server/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("../server/db")>();
  const { d1Fixture } = await import("./d1-fixture");
  return { ...original, openDb: async () => (await d1Fixture()).db };
});

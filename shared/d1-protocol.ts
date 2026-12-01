import { z } from "zod";

export const D1_ORIGIN = "http://loopi-db.internal";
export const indexCheckpointGuard = z
  .object({
    table: z.enum(["checkpoints", "live_checkpoints", "recording_checkpoints"]),
    number: z
      .string()
      .regex(/^[0-9]+$/)
      .nullable(),
    hash: z.string().min(1).max(100).nullable(),
  })
  .strict()
  .refine((g) => (g.number === null) === (g.hash === null));
export type IndexCheckpointGuard = z.infer<typeof indexCheckpointGuard>;
export const d1Statement = z
  .object({
    sql: z.string().min(1).max(24000),
    params: z
      .array(z.union([z.string().max(1000000), z.number().finite(), z.null()]))
      .max(100),
  })
  .strict();
export const d1Request = z.discriminatedUnion("op", [
  z.object({ op: z.literal("read"), statement: d1Statement }).strict(),
  z
    .object({
      op: z.literal("commit"),
      revision: z.number().int().nonnegative().nullable(),
      checkpoint: indexCheckpointGuard.optional(),
      statements: z.array(d1Statement).max(400),
    })
    .strict(),
]);
export type D1Statement = z.infer<typeof d1Statement>;
export type D1Request = z.infer<typeof d1Request>;
export type D1Reply = { revision: number; results: Record<string, any>[][] };

export function validD1Connection(env: Record<string, string | undefined>) {
  return (
    env.DB_BACKEND === "d1" &&
    env.D1_URL === D1_ORIGIN &&
    (env.D1_AUTH_TOKEN?.length || 0) >= 32
  );
}

import { z } from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);

/** A payment schedule: named stages whose shares total exactly 100%. */
export const paymentStagesSchema = z
  .array(z.object({ name: text(60), bps: z.number().int().min(1, "Each stage needs a share above zero").max(10000) }).strict())
  .min(1, "Add at least one stage")
  .max(20)
  .superRefine((stages, ctx) => {
    const total = stages.reduce((s, x) => s + x.bps, 0);
    if (total !== 10000) ctx.addIssue({ code: "custom", message: `Stages must total 100% (now ${total / 100}%)` });
  });

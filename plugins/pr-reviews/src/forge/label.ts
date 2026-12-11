// A label on a PR: one of the PR's labels, or the one a label event added or removed. Pure zod.
import { z } from "zod";

/** A label; `color` is a CSS hex color, `#rrggbb`. */
export const labelSchema = z.object({ name: z.string(), color: z.string() });
export type Label = z.infer<typeof labelSchema>;

// A label as GitHub serves it. Pure zod.
import { z } from "zod";
import type { Label } from "../forge/label.ts";

/** A label as gh and GitHub's GraphQL API serve it, with its color as hex without the `#`. */
export const ghLabelSchema = z.object({ name: z.string(), color: z.string() }).transform(({ name, color }): Label => ({ name, color: `#${color}` }));

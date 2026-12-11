// A commit as a merge request's page names it to git and to a review thread: its full sha, SHA-1's
// 40 hex digits or SHA-256's 64. Anything else GitLab sends, or a caller asks for, is refused, so
// no other text becomes a refspec, an endpoint's ref or a command in the review prompt. Pure.
import { z } from "zod";

export const commitShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "not a full commit sha");

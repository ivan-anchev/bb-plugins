// A comment's id. why apart from comment.ts: a decision names the comment its answer was given in
// (decision.ts AnswerSource), and comment.ts's own imports lead back to the decision.
import { z } from "zod";

export const commentIdSchema = z.string().regex(/^m[1-9][0-9]*$/, "A comment id is m1, m2 and so on").brand<"commentId">();
export type CommentId = z.infer<typeof commentIdSchema>;

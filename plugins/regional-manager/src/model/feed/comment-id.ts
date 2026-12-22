import { z } from "zod";

export const commentIdSchema = z.string().regex(/^m[1-9][0-9]*$/, "A comment id is m1, m2 and so on").brand<"commentId">();
export type CommentId = z.infer<typeof commentIdSchema>;

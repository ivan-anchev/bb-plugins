// What every part of the store shares: the database handle, the row behind a comment's or a reminder's id, and how a JSON column is read and written.
import type Database from "better-sqlite3";
import { z } from "zod";
import type { CommentId } from "../../model/feed/comment-id.ts";
import type { ReminderId } from "../../model/reminder.ts";

/** The plugin's database. why a function: the host closes the handle on reload and reopens it on the next call, so it is never kept. */
export type Db = () => Database.Database;

/** The row id behind a comment's or a reminder's id: `m4` and `r4` are row 4 of their tables. */
export const rowIdOf = (id: CommentId | ReminderId): number => Number(id.slice(1));

/** A JSON column, parsed with `schema`. why an issue, not a throw, for text that isn't JSON: a decode failure is invalid data, as a value the schema refuses is (REVIEW.md). */
export const json = <T>(schema: z.ZodType<T>) =>
  z
    .string()
    .transform((text, ctx): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        ctx.addIssue({ code: "custom", message: "Not JSON" });
        return z.NEVER;
      }
    })
    .pipe(schema);

/** A nullable JSON column, parsed with `schema`. */
export const nullableJson = <T>(schema: z.ZodType<T>) => json(schema).nullable();

/** A value for a nullable JSON column. */
export const jsonOrNull = (value: object | null): string | null => (value === null ? null : JSON.stringify(value));

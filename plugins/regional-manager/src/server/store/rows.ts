// What every part of the store shares: the database handle, and how a JSON column is read and written.
import type Database from "better-sqlite3";
import { z } from "zod";

/** The plugin's database. why a function: the host closes the handle on reload and reopens it on the next call, so it is never kept. */
export type Db = () => Database.Database;

/** The row id behind an id the plugin shows as a letter and a number, such as a comment's `m4` or a reminder's `r2`. */
export const rowIdOf = (id: string): number => Number(id.slice(1));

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

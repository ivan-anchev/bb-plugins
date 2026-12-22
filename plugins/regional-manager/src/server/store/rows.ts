import type Database from "better-sqlite3";
import { z } from "zod";
import type { CommentId } from "../../model/feed/comment-id.ts";
import type { ReminderId } from "../../model/reminder.ts";

export type Db = () => Database.Database;

export const rowIdOf = (id: CommentId | ReminderId): number => Number(id.slice(1));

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

export const nullableJson = <T>(schema: z.ZodType<T>) => json(schema).nullable();

export const jsonOrNull = (value: object | null): string | null => (value === null ? null : JSON.stringify(value));

import { z } from "zod";
import { avatarSchema, freeLook, randomStart, seedOf, type Avatar, type AvatarChoice } from "../../model/profile/avatar.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Db } from "./rows.ts";

export function lookFor(db: Db, choice: AvatarChoice): Avatar {
  if (choice.kind !== "auto") return choice;
  const rows = db().prepare("SELECT id, avatar FROM coordinators").all().map((row) => lookRowSchema.parse(row));
  return freeLook(randomStart(), rows.map(({ id, avatar }) => visibleLook(id, avatar)));
}

export const withAvatar = <Row extends { id: CoordinatorId; avatar: string }>({ avatar, ...row }: Row): Omit<Row, "avatar"> & { avatar: Avatar } => ({
  ...row,
  avatar: visibleLook(row.id, avatar),
});

const visibleLook = (id: string, json: string): Avatar => blobOf(json) ?? freeLook(seedOf(id), []);

const blobOf = (json: string): Avatar | null => avatarSchema.safeParse(decoded(json)).data ?? null;

function decoded(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const lookRowSchema = z.object({ id: z.string(), avatar: z.string() });

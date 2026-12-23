// A regional manager as the Managers view draws it beyond its thread: its id, its avatar and its
// description, which only the Regional Manager plugin keeps. Read through that plugin's published `coordinators`
// (its skills/crew-board/SKILL.md), parsed with this copy of its schema: a plugin imports nothing
// from another.
import { z } from "zod";

/** The plugin that starts regional managers, and owns their looks. */
export const REGIONAL_MANAGER = "regional-manager";

/** A regional manager's own thread: the Regional Manager plugin's only top-level kind (its agents and checks are its children). */
export function isManagerThread(t: { originPluginId: string | null; parentThreadId: string | null }): boolean {
  return t.originPluginId === REGIONAL_MANAGER && t.parentThreadId === null;
}

/** blob-avatar's 21 shapes, which the Regional Manager's picker offers. */
const SHAPES = ["circle", "pebble", "squircle", "capsule", "triangle", "diamond", "hexagon", "star", "cloud", "droplet", "heart", "ghost", "cat", "bear", "bunny", "amoeba", "flower", "clover", "leaf", "gem", "bubble"] as const;


/** The hues a manager's blob comes in, as the Regional Manager names and stores them. */
const MANAGER_HUES = ["white", "brown", "red", "orange", "amber", "green", "teal", "blue", "purple", "pink", "gray"] as const;

/** Each manager hue's colour, the user's own, as the Regional Manager paints it. */
export const MANAGER_HUE_COLORS: Record<(typeof MANAGER_HUES)[number], `#${string}`> = {
  white: "#ffffff",
  brown: "#996e42",
  red: "#e84447",
  orange: "#e87031",
  amber: "#e9993a",
  green: "#5ac078",
  teal: "#55b5a4",
  blue: "#3e82f4",
  purple: "#895df3",
  pink: "#e74897",
  gray: "#777777",
};

/** A still blob in one of the manager hues, with blob-avatar's neutral face, the only one the Regional Manager stores. */
const avatarSchema = z.object({ kind: z.literal("blob"), shape: z.enum(SHAPES), hue: z.enum(MANAGER_HUES), expression: z.literal("neutral") });
export type Avatar = z.infer<typeof avatarSchema>;

/**
 * A manager's avatar's side in its row, and the size its picture is asked for at. Everywhere else scales that one picture.
 * why: the size the name's line and the reply's line span exactly, with the gap between them (app.css .as-manager-words).
 */
export const AVATAR_SIZE = 36;

/** One path of a picture; `outline` is the width it is also stroked at, in its own fill. */
const pathSchema = z.object({ fill: z.string(), d: z.string(), outline: z.number().positive().optional() });
/** Paths that move together, under the name a gesture moves them by, seen at `opacity` while still. A part can hold others. */
const partSchema = z.object({
  part: z.string(),
  opacity: z.number().min(0).max(1),
  get paths(): z.ZodArray<z.ZodUnion<[typeof partSchema, typeof pathSchema]>> {
    return z.array(z.union([partSchema, pathSchema]));
  },
});
export type Piece = z.infer<typeof partSchema>["paths"][number];

/** One play of a robot's hover gesture, for a picture drawn `smallestSize` or larger: what each part does, as Web Animations keyframes. */
const gestureSchema = z.object({
  smallestSize: z.number(),
  moves: z.array(
    z.object({
      part: z.string(),
      ms: z.number().nonnegative(),
      after: z.number().nonnegative(),
      frames: z.array(
        z.object({
          transform: z.string().optional(),
          transformOrigin: z.string().optional(),
          opacity: z.number().optional(),
          easing: z.string().optional(),
          offset: z.number().min(0).max(1).optional(),
        }),
      ),
    }),
  ),
});
export type Gesture = z.infer<typeof gestureSchema>;

/**
 * A manager's avatar as the Regional Manager plugin drew it: SVG paths, painted in order in a `size`-square
 * view box, and its hover gestures, the one for the largest drawings first. A release from before gestures
 * sends bare paths alone: a picture that stays still.
 */
const pictureSchema = z.object({ size: z.number().positive(), paths: partSchema.shape.paths, gestures: z.array(gestureSchema).default([]) });
export type Picture = z.infer<typeof pictureSchema>;

/** A description as the Regional Manager plugin keeps it: trimmed, 1 to 500 characters; null for none. */
const descriptionSchema = z.string().trim().min(1).max(500).nullable();

/**
 * What the Managers view reads of one started manager; the rest of the record is dropped. `id` keys
 * its open work and names it in its issues' links; the card shows its description. `picture` is there
 * when the Regional Manager plugin has one to draw instead of the blob `avatar` names: its Blob avatars
 * setting is off, and its release is new enough to send one.
 */
export const managerLookSchema = z.object({ id: z.string().min(1), threadId: z.string().min(1), description: descriptionSchema, avatar: avatarSchema, picture: pictureSchema.optional() });
export type ManagerLook = z.infer<typeof managerLookSchema>;

/** The `coordinators` read's output, as far as the Managers view reads it: one look a manager's thread. */
export const coordinatorsReadSchema = z.object({
  coordinators: z.array(managerLookSchema).refine((looks) => new Set(looks.map(({ threadId }) => threadId)).size === looks.length, "Each manager's thread appears once"),
});

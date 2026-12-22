import type { Expression, Shape } from "blob-avatar";
import { z } from "zod";

export const SHAPES = ["circle", "pebble", "squircle", "capsule", "triangle", "diamond", "hexagon", "star", "cloud", "droplet", "heart", "ghost", "cat", "bear", "bunny", "amoeba", "flower", "clover", "leaf", "gem", "bubble"] as const satisfies readonly Shape[];
type Unlisted = Exclude<Shape, (typeof SHAPES)[number]>;
const everyShapeListed: [Unlisted] extends [never] ? true : Unlisted = true;

export const HUE_NAMES = ["white", "brown", "red", "orange", "amber", "green", "teal", "blue", "purple", "pink", "gray"] as const;

export const HUES: Record<(typeof HUE_NAMES)[number], `#${string}`> = {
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

export const EDGED_HUE = "white" satisfies (typeof HUE_NAMES)[number];

const EXPRESSION = "neutral" satisfies Expression;

export const avatarSchema = z.object({ kind: z.literal("blob"), shape: z.enum(SHAPES), hue: z.enum(HUE_NAMES), expression: z.literal(EXPRESSION) });
export type Avatar = z.infer<typeof avatarSchema>;

export const avatarChoiceSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("auto") }), avatarSchema]);
export type AvatarChoice = z.infer<typeof avatarChoiceSchema>;

const LOOKS = SHAPES.length * HUE_NAMES.length;

export const randomStart = (): number => Math.floor(Math.random() * LOOKS);

export function freeLook(start: number, taken: readonly Avatar[]): Avatar {
  return firstFree(start, taken) ?? lookAt(start % LOOKS);
}

export function shuffledLook(start: number, taken: readonly Avatar[], current: Avatar): Avatar {
  return firstFree(start, [...taken, current]) ?? current;
}

export function seedOf(id: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(id)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash;
}

function firstFree(start: number, taken: readonly Avatar[]): Avatar | null {
  const used = new Set(taken.map(lookKey));
  for (let step = 0; step < LOOKS; step++) {
    const look = lookAt((start + step) % LOOKS);
    if (!used.has(lookKey(look))) return look;
  }
  return null;
}

const lookAt = (slot: number): Avatar => ({ kind: "blob", shape: SHAPES[slot % SHAPES.length], hue: HUE_NAMES[Math.floor(slot / SHAPES.length)], expression: EXPRESSION });

const lookKey = ({ shape, hue }: Avatar): string => `${shape}/${hue}`;

import { HUES, type Avatar } from "../../../../../model/profile/avatar.ts";
import type { Tone } from "../iso/fill.ts";
import { labOf, lchOfHex, type Lab, type Lch } from "./oklch.ts";

export type Scheme = "light" | "dark";
export type Tones = Record<Tone, Lab>;

export function tonesOf(hue: Avatar["hue"], scheme: Scheme): Tones {
  return hue === "white" ? { ...WHITE_SHELL[scheme], ...GREY_JOINTS, ...LAMP } : { ...shellOf(lchOfHex(HUES[hue]), scheme), ...LAMP };
}

type ToneOf<Material extends string> = Extract<Tone, `${Material}-${string}`>;

const FLANK_DROP: Record<Scheme, number> = { light: -0.19, dark: -0.155 };
const PALEST: Record<Scheme, number> = { light: 0.885, dark: 0.94 };
const PALE_CHROMA: Record<Scheme, number> = { light: 0.42, dark: 0.3 };
const RUBBER_FLANK: Record<Scheme, number> = { light: 0.27, dark: 0.31 };
const LIGHTEST_PALE = 0.29;

function shellOf([lightness, chroma, hue]: Lch, scheme: Scheme): Record<Exclude<Tone, ToneOf<"lamp">>, Lab> {
  const isGrey = chroma < 0.02;
  const base = Math.min(0.72, Math.max(0.6, lightness));
  const tone = (lift: number, share: number, warmth = 0): Lab => labOf([base + lift, isGrey ? chroma : chroma * share, isGrey ? hue : leaned(hue, warmth)]);
  const pale = (lift: number, warmth: number): Lab => tone(Math.min(lift, PALEST[scheme] - base - (LIGHTEST_PALE - lift) * 0.8), PALE_CHROMA[scheme], warmth);
  const dim = (level: number, share: number): Lab => labOf([level, chroma * share, hue]);
  return {
    "body-top": tone(0.145, 0.88, 0.1),
    "body-front": tone(0.005, 1.05),
    "body-side": tone(FLANK_DROP[scheme], 0.95, -0.12),
    "pale-top": pale(LIGHTEST_PALE, 0.1),
    "pale-front": pale(0.215, 0),
    "pale-side": tone(0.05, 0.52, -0.1),
    "rubber-top": dim(0.5, 0.4),
    "rubber-front": dim(0.39, 0.38),
    "rubber-side": dim(RUBBER_FLANK[scheme], 0.35),
    ...glassOf(dim(0.24, 0.38), dim(0.34, 0.5)),
  };
}

const WARM = 1.57;
const COOL = 4.6;
function leaned(hue: number, warmth: number): number {
  const toward = warmth > 0 ? WARM : COOL;
  const gap = Math.atan2(Math.sin(toward - hue), Math.cos(toward - hue));
  return hue + Math.sign(gap) * Math.min(Math.abs(gap), Math.abs(warmth));
}

const glassOf = (deep: Lab, sky: Lab): Record<ToneOf<"glass">, Lab> => ({ "glass-top": sky, "glass-front": deep, "glass-side": deep });
const hex = (value: string): Lab => labOf(lchOfHex(value));

const LAMP: Record<ToneOf<"lamp">, Lab> = { "lamp-top": hex("#fff6dc"), "lamp-front": hex("#ffe19c"), "lamp-side": hex("#e9b862") };

const WHITE_SHELL: Record<Scheme, Record<ToneOf<"body" | "pale">, Lab>> = {
  dark: { "body-top": hex("#ffffff"), "body-front": hex("#dcdde3"), "body-side": hex("#9a9ca6"), "pale-top": hex("#b9bbc5"), "pale-front": hex("#989aa5"), "pale-side": hex("#6f717c") },
  light: { "body-top": hex("#eceded"), "body-front": hex("#cfd1d8"), "body-side": hex("#93959f"), "pale-top": hex("#c3c5cd"), "pale-front": hex("#a9abb5"), "pale-side": hex("#7f818c") },
};

const GREY_JOINTS: Record<ToneOf<"rubber" | "glass">, Lab> = {
  "rubber-top": hex("#74757f"),
  "rubber-front": hex("#53545e"),
  "rubber-side": hex("#3d3e47"),
  ...glassOf(labOf([0.25, 0.01, 4.8]), labOf([0.36, 0.012, 4.8])),
};

import type { Avatar } from "../../../../../model/profile/avatar.ts";
import { fillKey, type Fill } from "../iso/fill.ts";
import { remembered } from "../remembered.ts";
import { hexInGamut, lchOf } from "./oklch.ts";
import { tonesOf, type Tones } from "./tones.ts";

export type Paint = (fill: Fill) => string;

export const paintIn = remembered((hue: Avatar["hue"]): Paint => {
  const tones = { light: tonesOf(hue, "light"), dark: tonesOf(hue, "dark") };
  return remembered((fill: Fill) => {
    const [light, dark] = [mixed(tones.light, fill), mixed(tones.dark, fill)];
    return light === dark ? light : `light-dark(${light}, ${dark})`;
  }, fillKey);
});

function mixed(tones: Tones, { from, to, lean, light }: Fill): string {
  const [a, b] = [tones[from], tones[to]];
  const [lightness, ...tint] = lchOf([a[0] + (b[0] - a[0]) * lean, a[1] + (b[1] - a[1]) * lean, a[2] + (b[2] - a[2]) * lean]);
  return hexInGamut([Math.min(1, lightness + light), ...tint]);
}

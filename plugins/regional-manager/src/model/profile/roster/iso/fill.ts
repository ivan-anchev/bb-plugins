import type { Loop } from "./plane.ts";

export type Material = "body" | "pale" | "rubber" | "glass" | "lamp";
export type Side = "side" | "front" | "top";
export type Tone = `${Material}-${Side}`;
export type Fill = { from: Tone; to: Tone; lean: number; light: number };
export type Face = { fill: Fill; outline: Loop };

export const plain = (material: Material, side: Side): Fill => between(`${material}-${side}`, `${material}-${side}`, 0);
export const between = (from: Tone, to: Tone, lean: number): Fill => ({ from, to, lean, light: 0 });
export const lifted = (fill: Fill, light: number): Fill => ({ ...fill, light: fill.light + light });
export const fillKey = ({ from, to, lean, light }: Fill): string => [from, to, lean, light].join();
export const isLit = ({ from, to }: Fill): boolean => from.startsWith("lamp") && to.startsWith("lamp");

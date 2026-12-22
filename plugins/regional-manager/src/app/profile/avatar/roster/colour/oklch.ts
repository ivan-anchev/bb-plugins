export type Lab = readonly [lightness: number, a: number, b: number];
export type Lch = readonly [lightness: number, chroma: number, hue: number];

export const labOf = ([lightness, chroma, hue]: Lch): Lab => [lightness, chroma * Math.cos(hue), chroma * Math.sin(hue)];
export const lchOf = ([lightness, a, b]: Lab): Lch => [lightness, Math.hypot(a, b), Math.atan2(b, a)];

export function lchOfHex(hex: string): Lch {
  const [r, g, b] = [1, 3, 5].map((at) => toLinear(parseInt(hex.slice(at, at + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return lchOf([0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]);
}

const CHROMA_STEP = 0.004;
export function hexInGamut([lightness, chroma, hue]: Lch): string {
  let rgb = linearOf([lightness, chroma, hue]);
  for (let kept = chroma; kept > 0 && rgb.some((c) => c < -0.0005 || c > 1.0005); kept -= CHROMA_STEP) rgb = linearOf([lightness, kept, hue]);
  return `#${rgb.map((c) => Math.round(255 * toGamma(Math.min(1, Math.max(0, c)))).toString(16).padStart(2, "0")).join("")}`;
}

function linearOf(lch: Lch): number[] {
  const [lightness, a, b] = labOf(lch);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

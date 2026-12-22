// The working ring's geometry, copied from Activity Sidebar (src/ui/motion/ring.ts), since a plugin
// can't import another's: eight dashes on the 24 grid. An unseen lead runs two laps in one eased
// sweep; dashes near it stretch and lean toward it, stronger as they stretch; home, they settle even
// and rest 900 ms. Pure: ring.ts draws it.

const RUN = 3.9; // seconds
const REST = 900;

/** One run and its rest, in ms. */
export const PERIOD = RUN * 1000 + REST;

/** One dash: its arc in degrees clockwise from 12 o'clock, and how far its ink leans away from grey, 0 to 0.6. */
type Dash = { from: number; to: number; lift: number };

/** The ring `ms` into its period; `still`, its rest frame: eight even dashes. */
export function ringDashes(ms: number, still: boolean): Dash[] {
  const ph = Math.min(ms / 1000, RUN);
  const amp = still ? 0 : smooth(0, 0.55, ph) * (1 - smooth(RUN - 0.75, RUN, ph));
  const tau = ph / RUN;
  const lead = 720 * (0.5 - 0.5 * Math.cos(Math.PI * tau));
  // Where it pulls from: behind the lead, the more so the faster it goes.
  const pull = lead - 14 * Math.sin(Math.PI * tau);
  return Array.from({ length: 8 }, (_, i) => {
    const c = 45 * i;
    let dl = pull - c;
    dl -= 360 * Math.round(dl / 360);
    // Ahead of the pull it reaches a little; behind it, further.
    const sig = dl < 0 ? 26 : 40;
    const g = amp * Math.exp(-(dl * dl) / (sig * sig));
    const mid = c + Math.sign(dl) * 9 * g;
    const half = 10.95 * (1 + 1.3 * g);
    return { from: mid - half, to: mid + half, lift: 0.6 * g };
  });
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

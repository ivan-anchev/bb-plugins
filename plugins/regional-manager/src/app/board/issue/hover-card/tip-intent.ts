import type { CardPresence, StoppableIntent } from "./card-intent.ts";

const RESTS_AFTER = 400;

type Hover<Key> = { key: Key; restedAt: number | null; dismissed: boolean; timer: ReturnType<typeof setTimeout> };
type Focus<Key> = { key: Key; at: number; dismissed: boolean };

export function tipIntent<Key>(show: (key: Key | null) => void): StoppableIntent<Key> {
  let hover: Hover<Key> | null = null;
  let focus: Focus<Key> | null = null;
  let events = 0;
  let pressing = false;
  let pressed: ReturnType<typeof setTimeout> | undefined;

  const restedSinceFocus = (resting: Hover<Key> | null): resting is Hover<Key> => resting !== null && resting.restedAt !== null && (focus === null || resting.restedAt > focus.at);
  const shownTip = (): Key | null => {
    const latest = restedSinceFocus(hover) ? hover : focus;
    return latest !== null && !latest.dismissed ? latest.key : null;
  };
  const render = () => show(shownTip());
  const endHover = () => {
    clearTimeout(hover?.timer);
    hover = null;
  };
  const rest = (resting: Hover<Key>) => {
    resting.restedAt = ++events;
    render();
  };
  const dismiss = () => {
    if (hover !== null) hover.dismissed = true;
    if (focus !== null) focus.dismissed = true;
    render();
  };
  const presence: CardPresence = { close: dismiss, mounted: () => () => {} };

  return {
    enter(key) {
      if (hover?.key === key) return;
      endHover();
      const entered: Hover<Key> = { key, restedAt: null, dismissed: false, timer: setTimeout(() => rest(entered), RESTS_AFTER) };
      hover = entered;
    },
    leave(key) {
      if (hover?.key !== key) return;
      endHover();
      render();
    },
    focus(key) {
      if (pressing) return;
      focus = { key, at: ++events, dismissed: false };
      render();
    },
    blur(key) {
      if (focus?.key !== key) return;
      focus = null;
      render();
    },
    press() {
      pressing = true;
      clearTimeout(pressed);
      pressed = setTimeout(() => (pressing = false));
      dismiss();
    },
    gone(key) {
      if (hover?.key === key) endHover();
      if (focus?.key === key) focus = null;
      render();
    },
    presence: () => presence,
    start() {},
    stop() {
      endHover();
      clearTimeout(pressed);
    },
  };
}

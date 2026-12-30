import type { CardPresence, StoppableIntent } from "./card-intent.ts";

const RESTS_AFTER = 400;

type Hover<Key> = { key: Key; rested: boolean; dismissed: boolean; timer: ReturnType<typeof setTimeout> };
type Focus<Key> = { key: Key; dismissed: boolean };

export function tipIntent<Key>(show: (key: Key | null) => void): StoppableIntent<Key> {
  let hover: Hover<Key> | null = null;
  let focus: Focus<Key> | null = null;
  let pressing = false;
  let stopped = false;
  let pressed: ReturnType<typeof setTimeout> | undefined;

  const shownTip = (): Key | null => {
    if (hover !== null && hover.rested && !hover.dismissed) return hover.key;
    return focus !== null && !focus.dismissed ? focus.key : null;
  };
  const render = () => show(shownTip());
  const endHover = () => {
    clearTimeout(hover?.timer);
    hover = null;
  };
  const rest = (resting: Hover<Key>) => {
    resting.rested = true;
    render();
  };
  const dismiss = () => {
    if (hover !== null) hover.dismissed = true;
    if (focus !== null) focus.dismissed = true;
    render();
  };
  const forget = (key: Key) => {
    if (hover?.key === key) endHover();
    if (focus?.key === key) focus = null;
    render();
  };
  const presences = new Map<Key, CardPresence>();
  const presenceOf = (key: Key): CardPresence => ({
    close: dismiss,
    mounted: () => () =>
      queueMicrotask(() => {
        if (!stopped && shownTip() === key) forget(key);
      }),
  });

  return {
    enter(key) {
      if (hover?.key === key) return;
      endHover();
      const entered: Hover<Key> = { key, rested: false, dismissed: false, timer: setTimeout(() => rest(entered), RESTS_AFTER) };
      hover = entered;
    },
    leave(key) {
      if (hover?.key !== key) return;
      endHover();
      render();
    },
    focus(key) {
      if (pressing) return;
      focus = { key, dismissed: false };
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
    presence(key) {
      const known = presences.get(key) ?? presenceOf(key);
      presences.set(key, known);
      return known;
    },
    start() {
      stopped = false;
    },
    stop() {
      stopped = true;
      endHover();
      clearTimeout(pressed);
    },
  };
}

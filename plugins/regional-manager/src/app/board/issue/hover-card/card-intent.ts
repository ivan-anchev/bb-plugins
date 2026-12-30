import { useEffect, useMemo, useState } from "react";

export type CardIntent<Key> = {
  enter(key: Key): void;
  leave(key: Key): void;
  focus(key: Key): void;
  blur(key: Key): void;
  press(): void;
  presence(key: Key): CardPresence;
};

export type CardPresence = { close(): void; mounted(): () => void };

export function useCardIntent<Key>(opensAfter = OPEN_DELAY): { shown: Key | null; intent: CardIntent<Key> } {
  const [shown, setShown] = useState<Key | null>(null);
  const intent = useMemo(() => cardIntent<Key>(setShown, opensAfter), [opensAfter]);
  useEffect(() => {
    intent.start();
    return () => intent.stop();
  }, [intent]);
  return { shown, intent };
}

const OPEN_DELAY = 500;
const CLOSE_DELAY = 150;
const WARM = 400;

function cardIntent<Key>(show: (key: Key | null) => void, opensAfter: number): CardIntent<Key> & { start(): void; stop(): void } {
  let shown: Key | null = null;
  let onScreen: Key | null = null;
  let hovered: Key | null = null;
  let focused: Key | null = null;
  let closedAt = -Infinity;
  let pressing = false;
  let stopped = false;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;
  let pressed: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    clearTimeout(opening);
    clearTimeout(closing);
  };
  const open = (key: Key) => {
    cancel();
    shown = key;
    show(key);
  };
  const close = () => {
    cancel();
    if (shown === null) return;
    shown = null;
    closedAt = performance.now();
    show(null);
  };
  const settle = (key: Key) => {
    if (shown !== key || hovered === key || focused === key) return;
    clearTimeout(closing);
    closing = setTimeout(close, CLOSE_DELAY);
  };
  const warm = () => onScreen !== null || performance.now() - closedAt < WARM;
  const presences = new Map<Key, CardPresence>();
  const presenceOf = (key: Key): CardPresence => {
    const presence: CardPresence = {
      close,
      mounted() {
        presences.set(key, presence);
        onScreen = key;
        return () => {
          if (presences.get(key) === presence) presences.delete(key);
          if (onScreen === key) onScreen = null;
          if (hovered === key && shown === key) hovered = null;
          queueMicrotask(() => {
            if (stopped || shown !== key || (onScreen === key && focused === key)) return;
            if (focused === key) focused = null;
            close();
          });
        };
      },
    };
    return presence;
  };

  return {
    enter(key) {
      hovered = key;
      if (shown === key) return cancel();
      if (focused !== null && onScreen === focused) return;
      clearTimeout(opening);
      if (warm()) open(key);
      else opening = setTimeout(() => open(key), opensAfter);
    },
    leave(key) {
      if (hovered === key) hovered = null;
      clearTimeout(opening);
      settle(key);
    },
    focus(key) {
      if (pressing) return;
      focused = key;
      open(key);
    },
    blur(key) {
      if (focused === key) focused = null;
      if (shown === key && hovered !== null && hovered !== key) return open(hovered);
      settle(key);
    },
    press() {
      pressing = true;
      clearTimeout(pressed);
      pressed = setTimeout(() => (pressing = false));
      close();
    },
    presence: (key) => presences.get(key) ?? presenceOf(key),
    start() {
      stopped = false;
    },
    stop() {
      stopped = true;
      cancel();
      clearTimeout(pressed);
    },
  };
}

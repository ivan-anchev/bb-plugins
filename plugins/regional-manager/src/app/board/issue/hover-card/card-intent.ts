import { useEffect, useMemo, useState } from "react";
import { tipIntent } from "./tip-intent.ts";

export type CardIntent<Key> = {
  enter(key: Key): void;
  leave(key: Key): void;
  focus(key: Key): void;
  blur(key: Key): void;
  press(): void;
  gone(key: Key): void;
  presence(key: Key): CardPresence;
};

export type CardPresence = { close(): void; mounted(): () => void };

export type CardKind = "card" | "tip";

export function useCardIntent<Key>(kind: CardKind = "card"): { shown: Key | null; intent: CardIntent<Key> } {
  const [shown, setShown] = useState<Key | null>(null);
  const intent = useMemo(() => (kind === "tip" ? tipIntent<Key>(setShown) : cardIntent<Key>(setShown)), [kind]);
  useEffect(() => {
    intent.start();
    return () => intent.stop();
  }, [intent]);
  return { shown, intent };
}

export type StoppableIntent<Key> = CardIntent<Key> & { start(): void; stop(): void };

const OPENS_AFTER = 500;
const CLOSE_DELAY = 150;
const WARM = 400;

function cardIntent<Key>(show: (key: Key | null) => void): StoppableIntent<Key> {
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
  const hide = () => {
    if (shown === null) return;
    shown = null;
    closedAt = performance.now();
    show(null);
  };
  const close = () => {
    cancel();
    hide();
  };
  const settle = (key: Key) => {
    if (shown !== key || hovered === key || focused === key) return;
    clearTimeout(closing);
    closing = setTimeout(hide, CLOSE_DELAY);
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
      else opening = setTimeout(() => open(key), OPENS_AFTER);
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
    gone(key) {
      if (hovered !== key) return;
      hovered = null;
      clearTimeout(opening);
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

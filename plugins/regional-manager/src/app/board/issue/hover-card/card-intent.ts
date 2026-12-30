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

export type CardKind = "card" | "tip";

export function useCardIntent<Key>(kind: CardKind = "card"): { shown: Key | null; intent: CardIntent<Key> } {
  const [shown, setShown] = useState<Key | null>(null);
  const intent = useMemo(() => cardIntent<Key>(setShown, KINDS[kind]), [kind]);
  useEffect(() => {
    intent.start();
    return () => intent.stop();
  }, [intent]);
  return { shown, intent };
}

type CardRules = { opensAfter: number; opensAtOnceWhenWarm: boolean; focusOutranksHover: boolean };

const KINDS: Record<CardKind, CardRules> = {
  card: { opensAfter: 500, opensAtOnceWhenWarm: true, focusOutranksHover: true },
  tip: { opensAfter: 400, opensAtOnceWhenWarm: false, focusOutranksHover: false },
};

const CLOSE_DELAY = 150;
const WARM = 400;

function cardIntent<Key>(show: (key: Key | null) => void, rules: CardRules): CardIntent<Key> & { start(): void; stop(): void } {
  let shown: Key | null = null;
  let onScreen: Key | null = null;
  let hovered: Key | null = null;
  let focused: Key | null = null;
  let closedAt = -Infinity;
  let pressing = false;
  let stopped = false;
  let opening: { key: Key; timer: ReturnType<typeof setTimeout> } | null = null;
  let closing: ReturnType<typeof setTimeout> | undefined;
  let pressed: ReturnType<typeof setTimeout> | undefined;

  const stopOpening = () => {
    clearTimeout(opening?.timer);
    opening = null;
  };
  const openLater = (key: Key) => {
    stopOpening();
    opening = { key, timer: setTimeout(() => open(key), rules.opensAfter) };
  };
  const cancel = () => {
    stopOpening();
    clearTimeout(closing);
  };
  const reveal = (key: Key) => {
    shown = key;
    show(key);
  };
  const open = (key: Key) => {
    cancel();
    reveal(key);
  };
  const openKeepingHover = (key: Key) => {
    clearTimeout(closing);
    if (opening?.key === key) stopOpening();
    reveal(key);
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
      if (rules.focusOutranksHover && focused !== null && onScreen === focused) return;
      if (rules.opensAtOnceWhenWarm && warm()) open(key);
      else openLater(key);
    },
    leave(key) {
      if (hovered === key) hovered = null;
      stopOpening();
      if (!rules.focusOutranksHover && shown === key && focused !== null && focused !== key) return open(focused);
      settle(key);
    },
    focus(key) {
      if (pressing) return;
      focused = key;
      if (rules.focusOutranksHover) open(key);
      else openKeepingHover(key);
    },
    blur(key) {
      if (focused === key) focused = null;
      if (shown === key && hovered !== null && hovered !== key && opening?.key !== hovered) return open(hovered);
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

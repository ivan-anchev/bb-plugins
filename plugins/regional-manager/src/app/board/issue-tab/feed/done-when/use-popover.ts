import { useEffect, useState } from "react";
import { useEscapeToClose } from "../../../../ui/hold-escape.ts";

type SquareKey = `${number}:${number}` | `round:${number}`;

export type SquareProps = {
  shown: boolean;
  pinned: boolean;
  slot: { "data-square": SquareKey; onMouseEnter(): void; onMouseLeave(): void };
  button: { onFocus(): void; onBlur(): void; onClick(): void };
};

export function useSquarePopover(): (key: SquareKey) => SquareProps {
  const [pointer, setPointer] = useState<SquareKey | null>(null);
  const [focused, setFocused] = useState<SquareKey | null>(null);
  const [pinned, setPinned] = useState<SquareKey | null>(null);
  const [latest, setLatest] = useState<"pointer" | "focus">("focus");
  const [dismissed, setDismissed] = useState(false);
  const [first, second] = latest === "focus" ? [focused, pointer] : [pointer, focused];
  const shown = dismissed ? null : (first ?? second ?? pinned);
  const putAway = () => {
    setPinned(null);
    setDismissed(true);
  };
  useEscapeToClose(shown !== null, putAway);
  useUnpinOnPressOutside(pinned, setPinned);
  return (key) => ({
    shown: shown === key,
    pinned: pinned === key,
    slot: {
      "data-square": key,
      onMouseEnter: () => {
        setPointer(key);
        setLatest("pointer");
        setDismissed(false);
      },
      onMouseLeave: () => setPointer((now) => (now === key ? null : now)),
    },
    button: {
      onFocus: () => {
        setFocused(key);
        setLatest("focus");
        setDismissed(false);
      },
      onBlur: () => setFocused((now) => (now === key ? null : now)),
      onClick: () => {
        if (pinned === key) return putAway();
        setPinned(key);
        setDismissed(false);
      },
    },
  });
}

function useUnpinOnPressOutside(pinned: SquareKey | null, setPinned: (none: null) => void): void {
  useEffect(() => {
    if (pinned === null) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(`[data-square="${pinned}"]`) !== null) return;
      setPinned(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [pinned, setPinned]);
}

// Which square's popover shows in Done when, one at a time: the one the pointer or keyboard focus came
// to last, while it is still there; else the other of the two; else the one a press pinned. A press
// pins its square's popover, so it stays once the pointer and focus leave, as on a touch screen,
// which has no hover; pressing it again, a press anywhere outside it, or Escape wherever focus is
// puts it away. The popover sits inside its
// square's slot (square.tsx), so the pointer moving onto it stays on the square.
import { useEffect, useState } from "react";
import { useEscapeToClose } from "../../../../ui/hold-escape.ts";

/** A square: a criterion's, by its number and its round's, as `3:2`; or a round's own in the head, as `round:2`. */
type SquareKey = `${number}:${number}` | `round:${number}`;

/** What a square passes its slot and its button, and whether its popover shows. */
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
  // why: Tab to another square while the pointer rests on one, or a press pinned one, must show the square focus came to.
  const [latest, setLatest] = useState<"pointer" | "focus">("focus");
  // why a flag: Escape puts away what shows, though the pointer or focus stays; moving either on shows again.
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

/** While a square is pinned, a press outside its slot, its popover included, unpins it. */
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

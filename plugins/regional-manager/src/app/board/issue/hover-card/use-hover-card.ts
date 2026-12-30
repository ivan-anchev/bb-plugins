import type { FocusEvent, HTMLAttributes, PointerEvent } from "react";
import { useCardIntent, type CardKind, type CardPresence } from "./card-intent.ts";

export type HoverCards = {
  shown: string | null;
  trigger(key: string): HTMLAttributes<HTMLElement>;
  board: HTMLAttributes<HTMLDivElement>;
  presence(key: string): CardPresence;
  gone(key: string): void;
};

export function useHoverCards(kind?: CardKind): HoverCards {
  const { shown, intent } = useCardIntent<string>(kind);
  return {
    shown,
    presence: intent.presence,
    gone: intent.gone,
    trigger: (key) => ({
      onPointerEnter: (event: PointerEvent) => {
        if (event.pointerType !== "touch") intent.enter(key);
      },
      onPointerLeave: () => intent.leave(key),
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) intent.focus(key);
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) intent.blur(key);
      },
    }),
    board: {
      onPointerDownCapture: (event: PointerEvent) => {
        if (!(event.target instanceof Element && event.target.closest(".rmi-card") !== null)) intent.press();
      },
    },
  };
}

// A square in Done when: a round's result as a colour, on one criterion or on the round in sum, a
// button named in words, and its popover (popovers.tsx), shown as use-popover.ts decides. The popover
// sits in the square's slot, so the pointer moving onto it stays on the square.
import { useId, type ReactNode } from "react";
import { useRowPlacement } from "../../../issue/hover-card/placement.ts";
import type { CriterionResult } from "../../../../../model/verdict/verdict.ts";
import type { SquareProps } from "./use-popover.ts";

/**
 * How a square draws (done-when.css): a result's colour, filled on these words or a ring on a
 * criterion's earlier ones; an empty outline for a round that judged none; pulsing grey while verifying.
 */
export type Look = { mark: CriterionResult | "none" | "verifying"; earlier: boolean };

type SquareOptions = { name: string; look: Look; popover: SquareProps; label: string; children: ReactNode };

/** `name`: the button's; `label`: the popover's, which holds `children`. */
export function Square({ name, look, popover, label, children }: SquareOptions) {
  const id = useId();
  return (
    <div className="rmi-dw-slot" {...popover.slot}>
      <button type="button" className="rmi-dw-square" data-mark={look.mark} data-earlier={look.earlier || undefined} aria-label={name} aria-expanded={popover.shown} aria-describedby={popover.shown ? id : undefined} {...popover.button} />
      {popover.shown && (
        <Popover id={id} label={label}>
          {children}
        </Popover>
      )}
    </div>
  );
}

/**
 * A square's popover, at its strip's end, on the side of the strip with room for it, as a board row's
 * card is (hover-card/placement.ts), capped and scrolling inside when it fits on neither, and placed
 * again as the panel scrolls, so a pinned one flips to stay in view.
 */
function Popover({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const { ref, placement } = useRowPlacement({ anchorOf: stripOf, followsScroll: true });
  return (
    <div ref={ref} className="rmi-dw-pop" data-side={placement.side}>
      <div id={id} role="dialog" aria-label={label} className="rmi-dw-pop-card" style={placement.cap === null ? undefined : { maxHeight: placement.cap, overflowY: "auto" }}>
        {children}
      </div>
    </div>
  );
}

/** The strip a popover opens by (done-when.css `.rmi-dw-strip`, which places it). */
const stripOf = (popover: HTMLElement): Element | null => popover.closest(".rmi-dw-strip");

/** A square's look alone, as a popover's head shows it beside the result's word. */
export const SquareGlyph = ({ look }: { look: Look }) => <span aria-hidden className="rmi-dw-square" data-mark={look.mark} data-earlier={look.earlier || undefined} />;

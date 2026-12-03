// A square in Done when: a round's result as a colour, on one criterion or on the round in sum, a
// button named in words, and its popover (popovers.tsx), shown as use-popover.ts decides. The popover
// sits in the square's slot, so the pointer moving onto it stays on the square.
import { useId, type ReactNode } from "react";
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
        <div className="rmi-dw-pop">
          <div id={id} role="dialog" aria-label={label} className="rmi-dw-pop-card">
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

/** A square's look alone, as a popover's head shows it beside the result's word. */
export const SquareGlyph = ({ look }: { look: Look }) => <span aria-hidden className="rmi-dw-square" data-mark={look.mark} data-earlier={look.earlier || undefined} />;

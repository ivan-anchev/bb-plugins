import { useId, type ReactNode } from "react";
import { useRowPlacement } from "../../../issue/hover-card/placement.ts";
import type { CriterionResult } from "../../../../../model/verdict/verdict.ts";
import type { SquareProps } from "./use-popover.ts";

export type Look = { mark: CriterionResult | "none" | "verifying"; earlier: boolean };

type SquareOptions = { name: string; look: Look; popover: SquareProps; label: string; children: ReactNode };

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

const stripOf = (popover: HTMLElement): Element | null => popover.closest(".rmi-dw-strip");

export const SquareGlyph = ({ look }: { look: Look }) => <span aria-hidden className="rmi-dw-square" data-mark={look.mark} data-earlier={look.earlier || undefined} />;

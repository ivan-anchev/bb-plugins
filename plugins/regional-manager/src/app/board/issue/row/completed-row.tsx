import { handFocusTo } from "../../../ui/focus-hand-off.ts";

type CompletedRowProps = {
  count: number;
  open: boolean;
  controls: string;
  onToggle(): void;
};

export function CompletedRow({ count, open, controls, onToggle }: CompletedRowProps) {
  return (
    <div className="rmi-rowbox">
      <button
        ref={focusParentOnLeave}
        type="button"
        className="rmi-row"
        data-quiet
        aria-label={`${count} completed sub-issues`}
        aria-expanded={open}
        aria-controls={open ? controls : undefined}
        onClick={onToggle}
      >
        <span className="rmi-row-more">+{count} completed</span>
      </button>
    </div>
  );
}

const focusParentOnLeave = handFocusTo((row) => row.closest(".rmi-sub-issues")?.previousElementSibling?.querySelector<HTMLElement>(".rmi-row"));

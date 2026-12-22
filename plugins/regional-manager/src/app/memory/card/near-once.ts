import { useCallback, useState, type RefCallback } from "react";

const HALF_A_STRIP_AHEAD = "0px 50%";

export function useNearOnce(strip: HTMLElement | null): readonly [near: boolean, watch: RefCallback<HTMLElement>] {
  const [near, setNear] = useState(false);
  const watch = useCallback(
    (element: HTMLElement | null) => {
      if (element === null || strip === null || near) return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) setNear(true);
        },
        { root: strip, rootMargin: HALF_A_STRIP_AHEAD },
      );
      observer.observe(element);
      return () => observer.disconnect();
    },
    [strip, near],
  );
  return [near, watch];
}

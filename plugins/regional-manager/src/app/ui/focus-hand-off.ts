import { useLayoutEffect, useMemo, type RefCallback } from "react";

type FocusHandOff = { from: RefCallback<HTMLElement>; to: RefCallback<HTMLElement> };

export function useFocusHandOff(): FocusHandOff {
  return useMemo(() => {
    let handingOff = false;
    return {
      from: (region) => {
        if (region === null) return;
        return () => {
          if (region.contains(document.activeElement)) handingOff = true;
        };
      },
      to: (target) => {
        if (target === null || !handingOff) return;
        handingOff = false;
        target.focus();
      },
    };
  }, []);
}

export function handFocusTo(target: (region: HTMLElement) => HTMLElement | null | undefined): (region: HTMLElement | null) => (() => void) | undefined {
  return (region) => {
    if (region === null) return;
    return () => {
      if (region.contains(document.activeElement)) target(region)?.focus();
    };
  };
}

export const handFocusToPage = handFocusTo(pageOf);

type GroupFocus<Group> = {
  item(key: string): RefCallback<HTMLElement>;
  target(key: string): RefCallback<HTMLElement>;
  header(group: Group): RefCallback<HTMLElement>;
};

export function useFocusKeptAcrossGroups<Group>(groupOf: (key: string) => Group | null): GroupFocus<Group> {
  const kept = useMemo(() => {
    let pending: { key: string; page: HTMLElement | null } | null = null;
    const targets = new Map<string, HTMLElement>();
    const headers = new Map<Group, HTMLElement>();
    return {
      refs: {
        item: stablePerKey((key: string): RefCallback<HTMLElement> => (item) => {
          if (item === null) return;
          return () => {
            if (item.contains(document.activeElement)) pending = { key, page: pageOf(item) };
          };
        }),
        target: stablePerKey((key: string) => tracked(targets, key)),
        header: stablePerKey((group: Group) => tracked(headers, group)),
      },
      land(groupOf: (key: string) => Group | null) {
        if (pending === null) return;
        const { key, page } = pending;
        pending = null;
        const target = targets.get(key);
        const group = groupOf(key);
        (target ?? (group === null ? undefined : headers.get(group)) ?? page)?.focus();
      },
    };
  }, []);
  useLayoutEffect(() => kept.land(groupOf));
  return kept.refs;
}

function pageOf(element: HTMLElement): HTMLElement | null {
  return element.parentElement?.closest<HTMLElement>('[tabindex="0"]') ?? null;
}

function tracked<Key>(map: Map<Key, HTMLElement>, key: Key): (element: HTMLElement | null) => (() => void) | undefined {
  return (element) => {
    if (element === null) return;
    map.set(key, element);
    return () => {
      if (map.get(key) === element) map.delete(key);
    };
  };
}

function stablePerKey<Key>(make: (key: Key) => RefCallback<HTMLElement>): (key: Key) => RefCallback<HTMLElement> {
  const refs = new Map<Key, RefCallback<HTMLElement>>();
  return (key) => {
    const ref = refs.get(key) ?? make(key);
    refs.set(key, ref);
    return ref;
  };
}

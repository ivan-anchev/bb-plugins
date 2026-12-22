import type { CoordinatorId } from "../../model/role.ts";
import type { Store } from "./store.ts";

export function toldWrites<S extends Pick<Store, "everyFactWrites">>(store: S): { store: S; tell(listener: (id: CoordinatorId) => void): void } {
  let listener: (id: CoordinatorId) => void = () => {};
  let seen = store.everyFactWrites();

  function tellMoved(): void {
    const before = seen;
    seen = store.everyFactWrites();
    for (const [id, writes] of seen) if (before.get(id) !== writes) listener(id);
  }

  const told = new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        try {
          return Reflect.apply(value, target, args);
        } finally {
          tellMoved();
        }
      };
    },
  });
  return {
    store: told,
    tell: (next) => {
      listener = next;
    },
  };
}

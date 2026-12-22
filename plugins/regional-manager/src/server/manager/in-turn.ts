// One serial path per key: operations on one thing run one after another, in the order they were
// asked for, while operations on different things run side by side. A manager's record and its chat
// each run through one (manager-rpc.ts, chat/relay/state.ts), so an operation reads what it acts on only
// once it holds the path, and two never interleave their awaits.

/** Runs each key's operations one after another, in the order they were asked for. */
export function serialBy<Key>() {
  const tails = new Map<Key, Promise<unknown>>();
  return <T>(key: Key, operation: () => T | Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(operation);
    // why caught: a refused operation must not refuse the ones queued behind it.
    const tail = run.catch(() => {});
    tails.set(key, tail);
    void tail.then(() => tails.get(key) === tail && tails.delete(key));
    return run;
  };
}

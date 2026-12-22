export function serialBy<Key>() {
  const tails = new Map<Key, Promise<unknown>>();
  return <T>(key: Key, operation: () => T | Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(operation);
    const tail = run.catch(() => {});
    tails.set(key, tail);
    void tail.then(() => tails.get(key) === tail && tails.delete(key));
    return run;
  };
}

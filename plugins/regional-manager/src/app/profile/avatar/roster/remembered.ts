export function remembered<Input, Output>(make: (input: Input) => Output, keyOf: (input: Input) => unknown = (input) => input): (input: Input) => Output {
  const made = new Map<unknown, { output: Output }>();
  return (input) => {
    const key = keyOf(input);
    const known = made.get(key) ?? { output: make(input) };
    made.set(key, known);
    return known.output;
  };
}

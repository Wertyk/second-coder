export function diagnosticSnapshot<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    state: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

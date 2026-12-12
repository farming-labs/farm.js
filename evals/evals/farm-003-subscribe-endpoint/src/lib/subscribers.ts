const subscribers = new Set<string>();

/** Saves an address and reports whether it was new. */
export function addSubscriber(email: string): boolean {
  const before = subscribers.size;
  subscribers.add(email.toLowerCase());
  return subscribers.size > before;
}

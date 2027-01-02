import { ConvexReactClient } from "convex/react";

const clientsByURL = new Map<string, ConvexReactClient>();

export function readConvexReactClient(url: string): ConvexReactClient {
  const existing = clientsByURL.get(url);
  if (existing) return existing;
  // The first token was fetched moments ago. Without this, Convex asks for another one as soon as its
  // server accepted it, and the server runs every query of the page a second time.
  const client = new ConvexReactClient(url, { initialAuthTokenReuse: true });
  clientsByURL.set(url, client);
  return client;
}

import type {
  FarmDocsCompiledManifest,
  FarmDocsCompiledResponse,
} from "../docs/precompiled-runtime";

type Responses = Record<string, FarmDocsCompiledResponse>;

/** Intern identical docs bodies only in generated code. The adapter and runtime still exchange protocol 1. */
export function serializeFarmDocsManifest(manifest: FarmDocsCompiledManifest | null): string {
  if (!manifest) return "null";

  const { routes, navigation, api } = manifest;
  const indexes = new Map<string, number>();
  const shared: string[] = [];
  for (const group of [routes, navigation, api.markdown, api.static]) {
    if (!group) continue;
    for (const { body } of Object.values(group)) {
      if (!body) continue;
      const previous = indexes.get(body);
      if (previous === undefined) indexes.set(body, -1);
      else if (previous === -1) indexes.set(body, shared.push(body) - 1);
    }
  }
  if (!shared.length) return JSON.stringify(manifest);

  function encode(group: Responses) {
    return Object.fromEntries(
      Object.entries(group).map(([path, response]) => {
        const index = indexes.get(response.body);
        return [path, index !== undefined && index >= 0 ? { ...response, body: index } : response];
      }),
    );
  }

  const packed = JSON.stringify({
    ...manifest,
    routes: encode(routes),
    navigation: navigation && encode(navigation),
    api: { ...api, markdown: encode(api.markdown), static: encode(api.static) },
  });
  const bodies = JSON.stringify(shared);
  // The generated function reconstructs only response bodies, never arbitrary user metadata.
  return `((m, bodies) => {
    for (const group of [m.routes, m.navigation, m.api.markdown, m.api.static]) {
      if (!group) continue;
      for (const response of Object.values(group)) {
        if (typeof response.body === "number") response.body = bodies[response.body];
      }
    }
    return m;
  })(${packed}, ${bodies})`;
}

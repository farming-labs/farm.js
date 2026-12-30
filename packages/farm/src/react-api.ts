/**
 * Stands in for a React component or hook in an entry that an app without React loads: calling it
 * says where to find the renderer's own.
 */
export function reactApi(name: string): () => never {
  return () => {
    throw new Error(
      `[Farm] ${name} is a React API, and this app's renderer is not React. Use your renderer's bindings instead, such as @farm.js/solid/bindings.`,
    );
  };
}

// The build bundles the dependency-free Farm.js router. The core contract test checks this subset.
export declare function createFarmRouter(paths: string[]): {
  match(path: string): { route: { path: string }; params: Record<string, string> } | null;
  build(pattern: string, params: Record<string, string | readonly string[]>): string;
};

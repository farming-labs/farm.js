import type { SiteMetadata } from "./metadata.js";

/** The buffered methods of a Farm.js server renderer. Its output is trusted HTML. */
export interface MiniRenderer<T> {
  createElement?(type: unknown, props: unknown): T;
  renderToString(element: T): string | Promise<string>;
  renderToStringWithHead?(element: T): MiniMarkup | Promise<MiniMarkup>;
}

interface MiniMarkup {
  html: string;
  head: string;
}

/** The server entry from a Farm.js renderer descriptor. */
export interface FarmRenderer {
  name: string;
  server: string;
  appSetup?: string;
}

export type FarmConfig<T = unknown> = {
  /** Directory from which Node resolves a renderer descriptor and relative page directories. */
  root?: string;
  lang?: string;
  /** The site's metadata. Every page's own goes over it. */
  metadata?: SiteMetadata;
  /** Trusted HTML with one {{farm:bodyHtml}} slot. Only use app-owned markup. */
  shell?: string;
} & ({ renderer?: never } | { renderer: MiniRenderer<T> | FarmRenderer });

/** Declare the server renderer once, keeping its input type for every page. */
export function defineConfig<const Config extends FarmConfig>(config: Config): Config {
  return config;
}

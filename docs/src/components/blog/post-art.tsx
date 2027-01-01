import type { ReactNode } from "react";
import { BlogFigure } from "./figures";
import { INTEGRATIONS, IntegrationArtwork } from "./integration-artwork";
import { RELEASES, ReleaseArtwork } from "./release-artwork";
import {
  durableAgentsPost,
  agentNativePost,
  agentScanPost,
  agentWebsitePost,
  byocPost,
  infraMcpPost,
  compilersPost,
  launchPost,
  mcpfsPost,
  miniPost,
  nativeInternalsPost,
  nativePost,
  openshipPost,
  polyrouteBetaPost,
  releasePreviewPost,
  rendererPost,
  serverFnToolsPost,
  whyFarmPost,
} from "../../lib/blog";

/**
 * A post's presentation: the heading markup, which breaks where its author wants it to, and the
 * artwork in each of the two places it appears. The post header and the index card both read this,
 * so a title and its art are written once. `blog.test.ts` requires an entry for every post.
 */
export interface PostArt {
  heading: ReactNode;
  /** Full-bleed, beside the post's own header. */
  header: ReactNode;
  /** Inside the index card, next to the summary. */
  card: ReactNode;
}

export const POST_ART: Record<string, PostArt> = {
  [miniPost.href]: {
    heading: (
      <>
        Farm.js Mini. <span>Lightweight SSR, the fastest we&apos;ve measured.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="mini-readers" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="mini-readers" />
      </div>
    ),
  },
  [infraMcpPost.href]: {
    heading: (
      <>
        Infra, from your agent. <span>Deploy, debug, and preview from any MCP client.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <div className="blog-post-still blog-post-still--infra-mcp" aria-hidden="true" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <div className="blog-post-still blog-post-still--infra-mcp" aria-hidden="true" />
      </div>
    ),
  },
  [byocPost.href]: {
    heading: (
      <>
        Bring your own cloud. <span>Push to deploy to your own server.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <div className="blog-post-still blog-post-still--byoc" aria-hidden="true" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <div className="blog-post-still blog-post-still--byoc" aria-hidden="true" />
      </div>
    ),
  },
  [mcpfsPost.href]: {
    heading: (
      <>
        Mount any Farm.js app <span>as a filesystem.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="mcpfs-mount" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="mcpfs-mount" />
      </div>
    ),
  },
  [openshipPost.href]: {
    heading: (
      <>
        Farm.js on OpenShip. <span>Your app, your servers.</span>
      </>
    ),
    header: <IntegrationArtwork integration={INTEGRATIONS.openship} fullBleed />,
    card: <IntegrationArtwork integration={INTEGRATIONS.openship} />,
  },
  [whyFarmPost.href]: {
    heading: (
      <>
        Why build on Farm.js. <span>One app for people and their agents.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="one-app" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="one-app" />
      </div>
    ),
  },
  [compilersPost.href]: {
    heading: (
      <>
        Three ways to compile React. <span>One table to compare them.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="compiler-swap" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="compiler-swap" />
      </div>
    ),
  },
  [agentWebsitePost.href]: {
    heading: (
      <>
        Ship your agent with your website. <span>Same functions. Same auth. One deploy.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="agent-website" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="agent-website" />
      </div>
    ),
  },
  [serverFnToolsPost.href]: {
    heading: (
      <>
        Your server functions <span>are already MCP tools.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="server-fn-tool" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="server-fn-tool" />
      </div>
    ),
  },
  [polyrouteBetaPost.href]: {
    heading: (
      <>
        Rust and Go API routes <span>are in public beta.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="polyroute-languages" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="polyroute-languages" />
      </div>
    ),
  },
  [durableAgentsPost.href]: {
    heading: (
      <>
        Build durable agents with Farm.js. <span>Wait for a person, resume after a deploy.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="durable-refund" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="durable-refund" />
      </div>
    ),
  },
  [rendererPost.href]: {
    heading: (
      <>
        Build your own renderer, <span>build your own full-stack framework.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="renderer-seams" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="renderer-seams" />
      </div>
    ),
  },
  [agentScanPost.href]: {
    heading: (
      <>
        I asked 105 developer sites for Markdown. <span>A third answered with HTML.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="agent-scan" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="agent-scan" />
      </div>
    ),
  },
  [launchPost.href]: {
    heading: (
      <>
        Farm.js v0.1.0: Stable, Integrated, <span>and Agent-Native.</span>
      </>
    ),
    header: <ReleaseArtwork release={RELEASES["0.1.0"]} fullBleed />,
    card: <ReleaseArtwork release={RELEASES["0.1.0"]} />,
  },
  [releasePreviewPost.href]: {
    heading: (
      <>
        Farm.js 0.2. <span>From an API route to a native screen.</span>
      </>
    ),
    header: <ReleaseArtwork release={RELEASES["0.2.0"]} fullBleed />,
    card: <ReleaseArtwork release={RELEASES["0.2.0"]} />,
  },
  [agentNativePost.href]: {
    heading: (
      <>
        Making your site <span>agent-native.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="agent-layers" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="agent-layers" />
      </div>
    ),
  },
  [nativePost.href]: {
    heading: (
      <>
        Your web app, <span>native.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="ast-native" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="ast-native" />
      </div>
    ),
  },
  [nativeInternalsPost.href]: {
    heading: (
      <>
        How Farm.js draws a page natively, <span>and when it bails out.</span>
      </>
    ),
    header: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="mobile-arch" />
      </div>
    ),
    card: (
      <div className="blog-post-artwork">
        <BlogFigure fit kind="mobile-arch" />
      </div>
    ),
  },
};

import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { infraMcpPost, infraMcpSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own. The still card is
// opengraph-image.png beside this file, the film's first frame, which is also where its loop ends.
export const metadata = {
  openGraph: {
    title: infraMcpPost.title,
    description: infraMcpPost.description,
    url: infraMcpPost.href,
    // Discord plays og:video only when og:type is video or video.*.
    type: "video.other",
    videos: [
      {
        url: "/videos/farmjs-mcp.mp4",
        type: "video/mp4",
        width: 1920,
        height: 1080,
      },
    ],
  },
  // "player" overrides the root layout's card, so X plays openGraph.videos in Farm.js's player page.
  twitter: {
    card: "player",
    site: "@farming_labs",
    title: infraMcpPost.title,
    description: infraMcpPost.description,
  },
} satisfies Metadata;

const art = POST_ART[infraMcpPost.href];

export default function InfraFromYourAgentPostLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={infraMcpPost}
      sections={infraMcpSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

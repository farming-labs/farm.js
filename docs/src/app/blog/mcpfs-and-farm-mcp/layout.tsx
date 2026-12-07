import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { mcpfsPost, mcpfsSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own.
export const metadata = {
  openGraph: {
    title: mcpfsPost.title,
    description: mcpfsPost.description,
    type: "article",
    url: mcpfsPost.href,
  },
} satisfies Metadata;

const art = POST_ART[mcpfsPost.href];

export default function McpfsAndFarmMcpLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={mcpfsPost}
      sections={mcpfsSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

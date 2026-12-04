import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { agentWebsitePost, agentWebsiteSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own.
export const metadata = {
  openGraph: {
    title: agentWebsitePost.title,
    description: agentWebsitePost.description,
    type: "article",
    url: agentWebsitePost.href,
  },
} satisfies Metadata;

const art = POST_ART[agentWebsitePost.href];

export default function AgentWebsiteLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={agentWebsitePost}
      sections={agentWebsiteSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

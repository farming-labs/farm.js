import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { durableAgentsPost, durableAgentsSections } from "../../../lib/blog";

export const metadata = {
  openGraph: {
    title: durableAgentsPost.title,
    description: durableAgentsPost.description,
    type: "article",
    url: durableAgentsPost.href,
  },
} satisfies Metadata;

const art = POST_ART[durableAgentsPost.href];

export default function DurableAgentsLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={durableAgentsPost}
      sections={durableAgentsSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { miniPost, miniSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own.
export const metadata = {
  openGraph: {
    title: miniPost.title,
    description: miniPost.description,
    type: "article",
    url: miniPost.href,
  },
} satisfies Metadata;

const art = POST_ART[miniPost.href];

export default function FarmjsMiniLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={miniPost}
      sections={miniSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

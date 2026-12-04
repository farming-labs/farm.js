import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { compilersPost, compilersSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own.
export const metadata = {
  openGraph: {
    title: compilersPost.title,
    description: compilersPost.description,
    type: "article",
    url: compilersPost.href,
  },
} satisfies Metadata;

const art = POST_ART[compilersPost.href];

export default function CompilersLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={compilersPost}
      sections={compilersSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

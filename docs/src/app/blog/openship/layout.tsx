import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { openshipPost, openshipSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own. The image is
// opengraph-image.gif beside this file: the banner loop, starting on the frame that link previews
// without animation show.
export const metadata = {
  openGraph: {
    title: openshipPost.title,
    description: openshipPost.description,
    type: "article",
    url: openshipPost.href,
  },
} satisfies Metadata;

const art = POST_ART[openshipPost.href];

export default function OpenshipPostLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={openshipPost}
      sections={openshipSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

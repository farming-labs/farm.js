import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { serverFnToolsPost, serverFnToolsSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own.
export const metadata = {
  openGraph: {
    title: serverFnToolsPost.title,
    description: serverFnToolsPost.description,
    type: "article",
    url: serverFnToolsPost.href,
  },
} satisfies Metadata;

const art = POST_ART[serverFnToolsPost.href];

export default function ServerFnToolsLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={serverFnToolsPost}
      sections={serverFnToolsSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

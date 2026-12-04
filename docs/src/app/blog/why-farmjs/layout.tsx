import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { whyFarmPost, whyFarmSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own.
export const metadata = {
  openGraph: {
    title: whyFarmPost.title,
    description: whyFarmPost.description,
    type: "article",
    url: whyFarmPost.href,
  },
} satisfies Metadata;

const art = POST_ART[whyFarmPost.href];

export default function WhyFarmPostLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={whyFarmPost}
      sections={whyFarmSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

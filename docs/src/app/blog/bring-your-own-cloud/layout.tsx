import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { byocPost, byocSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own. The still card is
// opengraph-image.png beside this file, the film's first frame, which is also where its loop ends.
export const metadata = {
  openGraph: {
    title: byocPost.title,
    description: byocPost.description,
    url: byocPost.href,
    // Discord plays og:video only when og:type is video or video.*.
    type: "video.other",
    videos: [
      {
        url: "/videos/farmjs-byoc.mp4",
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
    title: byocPost.title,
    description: byocPost.description,
  },
} satisfies Metadata;

const art = POST_ART[byocPost.href];

export default function BringYourOwnCloudPostLayout({ children }: LayoutProps) {
  return (
    <BlogPostLayout
      post={byocPost}
      sections={byocSections}
      heading={art.heading}
      artwork={art.header}
    >
      {children}
    </BlogPostLayout>
  );
}

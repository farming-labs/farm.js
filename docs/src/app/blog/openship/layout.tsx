import type { LayoutProps, Metadata } from "@farm.js/core";
import { POST_ART } from "../../../components/blog/post-art";
import { BlogPostLayout } from "../../../components/blog/post-layout";
import { openshipPost, openshipSections } from "../../../lib/blog";

// The post's title and description come from page.md; Open Graph needs its own. The still card is
// opengraph-image.png beside this file. The video is the same card playing the banner's loop, and
// it starts on the PNG's frame, so the poster and the first frame match.
export const metadata = {
  openGraph: {
    title: openshipPost.title,
    description: openshipPost.description,
    url: openshipPost.href,
    // Discord plays og:video only when og:type is video or video.*.
    type: "video.other",
    videos: [
      {
        url: "/videos/openship-link-preview.mp4",
        type: "video/mp4",
        width: 1200,
        height: 630,
      },
    ],
  },
  // "player" overrides the root layout's card, so X plays openGraph.videos in Farm.js's player page,
  // as the home page does.
  twitter: {
    card: "player",
    site: "@farming_labs",
    title: openshipPost.title,
    description: openshipPost.description,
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

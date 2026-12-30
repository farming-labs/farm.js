import type { Metadata } from "../types";

// Every form here renders; see metadata.test.ts.
const url = new URL("https://app.example/image.png");

export const metadata: Metadata = {
  authors: { name: "Ada", url },
  openGraph: {
    url,
    images: ["/a.png", url, { url, width: "1200", height: 630 }],
    videos: ["/clip.mp4", { url, secureUrl: url }],
  },
  twitter: { images: [url, "/a.png"] },
  alternates: {
    canonical: url,
    languages: { fr: [{ url: "/fr", title: "Accueil" }], de: url },
    types: { "application/rss+xml": url },
  },
  icons: {
    icon: { url, media: "(prefers-color-scheme: dark)" },
    shortcut: url,
    apple: ["/apple.png", { url }],
    other: { rel: "mask-icon", url: "/mask.svg", color: "#f00" },
  },
  manifest: url,
};

export const listedIcons: Metadata = {
  authors: [{ name: "Ada" }, { url: "https://ada.example" }],
  openGraph: { images: url },
  icons: ["/icon.png", url, { rel: "apple-touch-icon", url }],
};

// @ts-expect-error an icon needs a url
export const missingUrl: Metadata = { icons: { icon: { media: "print" } } };
// @ts-expect-error an unknown Open Graph image field is a typo, not extra data
export const typo: Metadata = { openGraph: { images: [{ url, widht: 1200 }] } };

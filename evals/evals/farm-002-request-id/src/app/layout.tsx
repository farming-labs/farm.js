import type { LayoutProps, Metadata } from "@farm.js/core";

export const metadata: Metadata = {
  title: "Field Notes",
  description: "Short posts from the farm.",
};

export default function RootLayout({ children }: LayoutProps) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body>{children}</body>
    </html>
  );
}

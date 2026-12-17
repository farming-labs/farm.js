import type { LayoutProps, Metadata } from "@farm.js/core";
import "./globals.css";
import "./solid.css";

export const metadata: Metadata = {
  title: "Farm.js Solid App",
  description: "Built with Farm.js, the framework for the web and agents",
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml", sizes: "any" }],
  },
};

export default function RootLayout(props: LayoutProps) {
  return <>{props.children}</>;
}

import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Webhooks Integration — Farm.js",
  description: "Send signed Standard Webhooks events and receive deduplicated provider webhooks.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

import { defineDocs } from "@farming-labs/docs";
import { pixelBorder } from "@farming-labs/theme-production/pixel-border";
import type { FarmDocsSidebarItem, FarmDocsSocialImageConfig } from "@farm.js/core";
import { FARM_VERSION } from "@farm.js/core/version";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { DocsVersionSelect } from "./src/components/docs-version-select";
import { agentSupportInvitation } from "./src/lib/agent-support";
import { agentFeedbackPayloadSchema } from "./src/lib/agent-feedback-schema";
import { docsVersions } from "./src/lib/docs-versions";
import {
  siCloudflare,
  siConvex,
  siNextdotjs,
  siNuxt,
  siPreact,
  siReact,
  siSentry,
  siSolid,
  siSvelte,
  siTanstack,
  siV0,
  siVuedotjs,
} from "simple-icons";

type FarmDocsSerializableConfig = Parameters<typeof defineDocs>[0] & {
  favicon?: string;
  icons?: Record<string, string>;
  navigation?: {
    sidebar?: FarmDocsSidebarItem[];
  };
  socialImage?: boolean | FarmDocsSocialImageConfig;
};

const brandPath = (path: string, viewBox = "0 0 24 24") =>
  `<svg viewBox="${viewBox}" focusable="false"><path fill="currentColor" stroke="none" d="${path}"></path></svg>`;

const brandSvg = (content: string, viewBox = "0 0 24 24") =>
  `<svg viewBox="${viewBox}" focusable="false">${content}</svg>`;

// The build reads this config from the docs app and embeds the fonts in the JSON copy that
// renders social images. The production server also imports this module (for the adapter's
// icons and components), where node_modules isn't on disk, so it goes without the fonts there
// rather than failing every request. The browser imports it as well, to restore the callbacks
// the server's JSON copy of the config can't carry (agent feedback's `onFeedback`). It has no
// filesystem and never renders social images, so it skips the lookup.
const resolveGeistFontsDirectory = () => {
  if (typeof process === "undefined") return undefined;
  const candidates = [
    path.join(process.cwd(), "node_modules", "geist", "dist", "fonts"),
    path.join(process.cwd(), "docs", "node_modules", "geist", "dist", "fonts"),
    path.join(process.cwd(), "..", "docs", "node_modules", "geist", "dist", "fonts"),
  ];
  return candidates.find((candidate) => existsSync(candidate));
};

// T3 Chat has no published mark, so its menu entry uses a neutral chat glyph (Lucide).
const chatIcon = brandSvg(
  '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>',
);

const geistFontsDirectory = resolveGeistFontsDirectory();
const embeddedWoff2 = (directory: string, ...segments: string[]) =>
  `data:font/woff2;base64,${readFileSync(path.join(directory, ...segments)).toString("base64")}`;

const icons = {
  // Lucide paths, serialized like the other sidebar icons below.
  lightbulb:
    '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"></path><path d="M9 18h6"></path><path d="M10 22h4"></path>',
  network:
    '<rect x="16" y="16" width="6" height="6" rx="1"></rect><rect x="2" y="16" width="6" height="6" rx="1"></rect><rect x="9" y="2" width="6" height="6" rx="1"></rect><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"></path><path d="M12 12V8"></path>',
  smartphone:
    '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"></rect><path d="M12 18h.01"></path>',
  activity: '<path d="M22 12h-4l-3 7L9 5l-3 7H2"></path>',
  "brand-auth0": brandPath(
    "M21.98 7.448L19.62 0H4.347L2.02 7.448c-1.352 4.312.03 9.206 3.815 12.015L12.007 24l6.157-4.552c3.755-2.81 5.182-7.688 3.815-12.015l-6.16 4.58 2.343 7.45-6.157-4.597-6.158 4.58 2.358-7.433-6.188-4.55 7.63-.045L12.008 0l2.356 7.404 7.615.044z",
  ),
  "brand-authjs": brandSvg(
    '<path fill="currentColor" stroke="none" d="M12 1.8 4 4.3v6.1c0 5.2 3.2 9.7 8 11.8 4.8-2.1 8-6.6 8-11.8V4.3L12 1.8Z"></path><path fill="var(--color-fd-background, #000)" stroke="none" d="M10.5 12.3a3.4 3.4 0 1 1 2.7-1.4l4.2 4.2v2.1h-2.1v-1.5h-1.5v-1.5h-1.5l-1.8-1.9Zm-1.2-2.2a1.1 1.1 0 1 0 0-2.2 1.1 1.1 0 0 0 0 2.2Z"></path>',
  ),
  "brand-autumn": brandPath(
    "M10.714 9.069 7.904 15.495l2.202 2.855 6.531-8.438-7.366 13.039 10.936-6.598V4.85l-9.493 4.219Z",
    "0 0 28 28",
  ),
  "brand-better-auth": brandPath(
    "M0 3.39v17.22h5.783V15.06h6.434V8.939H5.783V3.39ZM12.217 8.94h5.638v6.122h-5.638v5.548H24V3.391H12.217Z",
  ),
  "brand-clerk": brandPath(
    "m21.47 20.829-2.881-2.881a.572.572 0 0 0-.7-.084 6.854 6.854 0 0 1-7.081 0 .576.576 0 0 0-.7.084l-2.881 2.881a.576.576 0 0 0-.103.69.57.57 0 0 0 .166.186 12 12 0 0 0 14.113 0 .58.58 0 0 0 .239-.423.576.576 0 0 0-.172-.453Zm.002-17.668-2.88 2.88a.569.569 0 0 1-.701.084A6.857 6.857 0 0 0 8.724 8.08a6.862 6.862 0 0 0-1.222 3.692 6.86 6.86 0 0 0 .978 3.764.573.573 0 0 1-.083.699l-2.881 2.88a.567.567 0 0 1-.864-.063A11.993 11.993 0 0 1 6.771 2.7a11.99 11.99 0 0 1 14.637-.405.566.566 0 0 1 .232.418.57.57 0 0 1-.168.448Zm-7.118 12.261a3.427 3.427 0 1 0 0-6.854 3.427 3.427 0 0 0 0 6.854Z",
  ),
  "brand-cloudflare": brandPath(siCloudflare.path),
  "brand-convex": brandPath(siConvex.path, "-2 -2 28 28"),
  "brand-eve": brandSvg(
    '<rect width="102" height="102" fill="currentColor" stroke="none"></rect><path fill="var(--color-fd-background, #fff)" stroke="none" d="M49.28 66.94 75.03 34.96h-6.89L47.91 60.11l-5.49 6.83h6.86ZM0 34.96h42.4v5.11H0zm0 13.32h27.66v5.11H0zm0 13.54h27.66v5.11H0zm69.63-26.86H102v5.11H69.63zm4.71 13.32H102v5.11H74.34zm0 13.54H102v5.11H74.34z"></path>',
    "0 0 102 102",
  ),
  "brand-inngest": brandSvg(
    '<path fill="currentColor" stroke="none" d="M4 3.5a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2Zm2.3 6.6H1.7v10.4h4.6V10.1Zm2 10.4V10h4l.2 1.2a5 5 0 0 1 3.6-1.5c3 0 4.9 2 4.9 5.4v5.4h-4.6v-5.2c0-1.1-.5-1.7-1.4-1.7-1.1 0-2 .8-2 2.2v4.7H8.3Z"></path>',
  ),
  "brand-nextjs": brandPath(siNextdotjs.path),
  "brand-nuxt": brandPath(siNuxt.path),
  "brand-polar": brandPath(
    "M66.428 274.26c68.448 46.333 161.497 28.406 207.83-40.041 46.335-68.448 28.408-161.497-40.04-207.83C165.77-19.946 72.721-2.019 26.388 66.428-19.948 134.878-2.02 227.928 66.427 274.26ZM47.956 116.67c-17.119 52.593-11.412 105.223 11.29 139.703C18.04 217.361 7.275 150.307 36.943 92.318c18.971-37.082 50.622-62.924 85.556-73.97-31.909 18.363-59.945 53.466-74.544 98.322Zm127.391 166.467c36.03-10.531 68.864-36.752 88.338-74.815 29.416-57.497 19.083-123.905-21.258-163.055 21.793 34.496 27.046 86.275 10.204 138.02-15.016 46.134-44.246 81.952-77.284 99.85Zm8.28-16.908c24.318-20.811 44.389-55.625 53.308-97.439 14.098-66.097-4.384-127.592-41.823-148.113 19.858 26.718 29.91 78.613 23.712 136.656-4.739 44.391-18.01 83.26-35.197 108.896ZM63.717 131.844c-14.201 66.586 4.66 128.501 42.657 148.561-20.378-26.396-30.777-78.891-24.498-137.694 4.661-43.657 17.574-81.974 34.349-107.614-23.957 20.886-43.687 55.392-52.507 96.747Zm136.117 17.717c1.074 67.912-20.244 123.317-47.612 123.748-27.369.433-50.425-54.27-51.498-122.182-1.073-67.913 20.244-123.318 47.613-123.75 27.368-.432 50.425 54.271 51.497 122.184Z",
    "0 0 300 300",
  ),
  "brand-preact": brandPath(siPreact.path),
  "brand-react": brandPath(siReact.path),
  "brand-resend": brandPath(
    "M14.679 0c4.648 0 7.413 2.765 7.413 6.434s-2.765 6.434-7.413 6.434H12.33L24 24h-8.245l-8.88-8.44c-.636-.588-.93-1.273-.93-1.86 0-.831.587-1.565 1.713-1.883l4.574-1.224c1.737-.465 2.936-1.81 2.936-3.572 0-2.153-1.761-3.4-3.939-3.4H0V0z",
  ),
  "brand-sentry": brandPath(siSentry.path),
  "brand-shadcn": brandPath(
    "M22.219 11.784 11.784 22.219c-.407.407-.407 1.068 0 1.476.407.407 1.068.407 1.476 0L23.695 13.26c.407-.408.407-1.069 0-1.476-.408-.407-1.069-.407-1.476 0ZM20.132.305.305 20.132c-.407.407-.407 1.068 0 1.476.408.407 1.069.407 1.476 0L21.608 1.781c.407-.407.407-1.068 0-1.476-.408-.407-1.069-.407-1.476 0Z",
  ),
  "brand-stripe": brandPath(
    "M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z",
  ),
  "brand-supabase": brandPath(
    "M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z",
  ),
  "brand-solid": brandPath(siSolid.path),
  "brand-svelte": brandPath(siSvelte.path),
  "brand-tanstack": brandPath(siTanstack.path),
  "brand-trigger": brandSvg(
    '<path d="M5 13.3 13.2 3 12.1 10.5H18L8.7 21l1.5-7.7H5Z" fill="currentColor" stroke="none"></path>',
  ),
  "brand-unkey": brandSvg(
    '<path d="M170.8 115V340.6H341.2L284.4 397H170.8C139.418 397 114 371.761 114 340.6V115H170.8Z" fill="currentColor" stroke="none"></path><path d="M398 284.2L341.2 340.6V115H398V284.2Z" fill="currentColor" stroke="none"></path>',
    "0 0 512 512",
  ),
  "brand-vue": brandPath(siVuedotjs.path),
  "brand-workos": brandSvg(
    '<path fill="currentColor" stroke="none" d="M0 24c0 1.1.3 2.1.8 3l9.7 16.8c1 1.7 2.5 3.1 4.4 3.7 3.6 1.2 7.5-.3 9.4-3.5l2.3-4.1-9.2-16 9.8-16.9L29.5 3c.7-1.2 1.6-2.2 2.7-3h-15c-2.6 0-5.1 1.4-6.4 3.7L.8 21C.3 21.9 0 22.9 0 24z"></path><path fill="currentColor" stroke="none" d="M55.4 24c0-1.1-.3-2.1-.8-3L44.8 4c-1.9-3.3-5.8-4.7-9.4-3.5-1.9.6-3.4 2-4.4 3.7L28.7 8 38 24l-9.8 16.9-2.3 4.1c-.7 1.2-1.6 2.2-2.7 3h15.1c2.6 0 5.1-1.4 6.4-3.7l10-17.3c.4-.9.7-1.9.7-3z"></path>',
    "0 0 55.4 48",
  ),
  "badge-check":
    '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"></path><path d="m16 9-5.5 5.5L8 12"></path>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M4 4v15.5A2.5 2.5 0 0 1 6.5 22H20V6a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 0 4 6.5"></path>',
  box: '<path d="m21 16-9 5-9-5V8l9-5 9 5z"></path><path d="m3.3 7.3 8.7 5 8.7-5"></path><path d="M12 22V12"></path>',
  braces:
    '<path d="M8 3H7a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h1"></path><path d="M16 3h1a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3a2 2 0 0 1-2 2h-1"></path>',
  "calendar-clock":
    '<path d="M16 14v2.2l1.6 1"></path><path d="M16 2v3"></path><path d="M21 7.338V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2.338"></path><path d="M3 9h5.859"></path><path d="M8 2v3"></path><circle cx="16" cy="16" r="6"></circle>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"></rect><path d="M2 10h20"></path>',
  chart:
    '<path d="M3 3v16a2 2 0 0 0 2 2h16"></path><path d="M18 17V9"></path><path d="M13 17V5"></path><path d="M8 17v-3"></path>',
  cloud: '<path d="M17.5 19H8a6 6 0 1 1 5.5-8.5A4.5 4.5 0 1 1 17.5 19Z"></path>',
  "cloud-cog":
    '<path d="m10.852 19.772-.383.924"></path><path d="m13.148 14.228.383-.923"></path><path d="M13.148 19.772a3 3 0 1 0-2.296-5.544l-.383-.923"></path><path d="m13.53 20.696-.382-.924a3 3 0 1 1-2.296-5.544"></path><path d="m14.772 15.852.923-.383"></path><path d="m14.772 18.148.923.383"></path><path d="M4.2 15.1a7 7 0 1 1 9.93-9.858A7 7 0 0 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.2"></path><path d="m9.228 15.852-.923-.383"></path><path d="m9.228 18.148-.923.383"></path>',
  code: '<path d="m8 9-4 3 4 3"></path><path d="m16 9 4 3-4 3"></path><path d="m14 5-4 14"></path>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"></path><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"></path>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><path d="M14 2v6h6"></path>',
  folder: '<path d="M3 6h6l2 2h10v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>',
  globe:
    '<circle cx="12" cy="12" r="10"></circle><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"></path><path d="M2 12h20"></path>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="9" cy="9" r="2"></circle><path d="m21 15-5-5L5 21"></path>',
  gauge: '<path d="M12 14 16 9"></path><path d="M4 20a9 9 0 1 1 16 0"></path>',
  key: '<circle cx="7.5" cy="14.5" r="3.5"></circle><path d="M10 12 21 3"></path><path d="m16 8 2 2"></path><path d="m19 5 2 2"></path>',
  layers:
    '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"></path><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"></path><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"></path>',
  layout:
    '<rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M3 9h18"></path><path d="M9 21V9"></path>',
  languages:
    '<path d="m5 8 6 6"></path><path d="m4 14 6-6 2-3"></path><path d="M2 5h12"></path><path d="M7 2h1"></path><path d="m22 22-5-10-5 10"></path><path d="M14 18h6"></path>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="m3 7 9 6 9-6"></path>',
  monitor:
    '<rect x="3" y="4" width="18" height="13" rx="2"></rect><path d="M8 21h8"></path><path d="M12 17v4"></path>',
  plug: '<path d="M12 22v-5"></path><path d="M9 8V2"></path><path d="M15 8V2"></path><path d="M7 8h10v4a5 5 0 0 1-10 0z"></path>',
  rocket:
    '<path d="M4.5 16.5 3 21l4.5-1.5"></path><path d="M9 15 4 10l6-6c4-4 9-1 10 0 1 1 4 6 0 10l-6 6-5-5Z"></path><path d="M15 9h.01"></path>',
  route:
    '<circle cx="6" cy="19" r="3"></circle><circle cx="18" cy="5" r="3"></circle><path d="M9 19h4a5 5 0 0 0 5-5V8"></path>',
  search: '<circle cx="11" cy="11" r="7"></circle><path d="m21 21-4.3-4.3"></path>',
  server:
    '<rect x="3" y="4" width="18" height="7" rx="2"></rect><rect x="3" y="13" width="18" height="7" rx="2"></rect><path d="M7 8h.01"></path><path d="M7 17h.01"></path>',
  settings:
    '<path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"></path><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2 3.4-.2-.1a1.7 1.7 0 0 0-2 .2 1.7 1.7 0 0 0-.8 1.7V22H9.2v-.3a1.7 1.7 0 0 0-.8-1.7 1.7 1.7 0 0 0-2-.2l-.2.1-2-3.4.1-.1A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.4-1.1H3v-3.8h.2A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1 2-3.4.2.1a1.7 1.7 0 0 0 2-.2 1.7 1.7 0 0 0 .8-1.7V2h5.6v.3a1.7 1.7 0 0 0 .8 1.7 1.7 1.7 0 0 0 2 .2l.2-.1 2 3.4-.1.1A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.4 1.1h.2v3.8h-.2a1.7 1.7 0 0 0-1.4 1.1Z"></path>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"></path>',
  sparkles:
    '<path d="M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5Z"></path><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z"></path>',
  terminal: '<path d="m4 17 6-6-6-6"></path><path d="M12 19h8"></path>',
  timer:
    '<circle cx="12" cy="13" r="8"></circle><path d="M12 9v4l2 2"></path><path d="M9 2h6"></path><path d="M12 2v3"></path>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0 5 5L10 21l-5-5 9.7-9.7Z"></path>',
  zap: '<path d="M13 2 3 14h8l-1 8 10-12h-8z"></path>',
};

const sidebar = [
  {
    label: "Start",
    icon: "sparkles",
    children: [
      { label: "Why?", slug: "", icon: "sparkles" },
      { label: "Getting Started", slug: "getting-started", icon: "rocket" },
      { label: "Stability and Support", slug: "stability", icon: "shield" },
      { label: "Upgrading to 0.1", slug: "upgrading", icon: "rocket" },
      { label: "Project Structure", slug: "project-structure", icon: "folder" },
      { label: "Configuration", slug: "configuration", icon: "settings" },
      { label: "Layers", slug: "layers", icon: "box" },
    ],
  },
  {
    label: "Core",
    icon: "box",
    children: [
      { label: "Routing", slug: "routing", icon: "route" },
      {
        label: "Renderers",
        icon: "layout",
        children: [
          { label: "Overview", slug: "renderers", icon: "layout" },
          { label: "React", slug: "renderers/react", icon: "brand-react" },
          { label: "Preact", slug: "renderers/preact", icon: "brand-preact" },
          { label: "Solid", slug: "renderers/solid", icon: "brand-solid" },
          { label: "Vue", slug: "renderers/vue", icon: "brand-vue" },
          { label: "Svelte", slug: "renderers/svelte", icon: "brand-svelte" },
          { label: "Custom", slug: "renderers/custom", icon: "code" },
        ],
      },
      { label: "Internationalization", slug: "internationalization", icon: "languages" },
      { label: "Layouts", slug: "layouts", icon: "layout" },
      { label: "Rendering Model", slug: "server-rendering", icon: "monitor" },
      { label: "Islands and islx", slug: "server-rendering/islands", icon: "network" },
      { label: "Built-in Authentication", slug: "auth", icon: "lock" },
      { label: "Images", slug: "images", icon: "image" },
      { label: "Fonts", slug: "fonts", icon: "file" },
      { label: "Themes", slug: "themes", icon: "sparkles" },
      { label: "Environment Functions", slug: "environment-functions", icon: "code" },
      { label: "Middleware", slug: "middleware", icon: "shield" },
    ],
  },
  {
    label: "Data and APIs",
    icon: "database",
    children: [
      { label: "Query and Params", slug: "query", icon: "search" },
      { label: "API Routes", slug: "api-routes", icon: "server" },
      { label: "API Client", slug: "api-client", icon: "terminal" },
      { label: "Backend-Only Apps", slug: "backend", icon: "server" },
      { label: "Server Queries", slug: "server-queries", icon: "database" },
      { label: "Local-First Patterns", slug: "local-first", icon: "zap" },
      { label: "Storage", slug: "storage", icon: "database" },
    ],
  },
  {
    label: "Integrations",
    icon: "plug",
    children: [
      { label: "Overview", slug: "integrations", icon: "plug" },
      {
        label: "Build",
        icon: "braces",
        children: [
          {
            label: "Custom Integrations",
            slug: "integrations/custom",
            icon: "braces",
          },
        ],
      },
      {
        label: "Payment",
        icon: "card",
        children: [
          { label: "Stripe", slug: "integrations/stripe", icon: "brand-stripe" },
          { label: "Autumn", slug: "integrations/autumn", icon: "brand-autumn" },
          { label: "Polar", slug: "integrations/polar", icon: "brand-polar" },
        ],
      },
      {
        label: "Auth",
        icon: "lock",
        children: [
          { label: "Overview", slug: "integrations/auth", icon: "lock" },
          {
            label: "Better Auth",
            slug: "integrations/auth/better-auth",
            icon: "brand-better-auth",
          },
          { label: "Auth.js", slug: "integrations/auth/authjs", icon: "brand-authjs" },
          { label: "Clerk", slug: "integrations/auth/clerk", icon: "brand-clerk" },
          { label: "Auth0", slug: "integrations/auth/auth0", icon: "brand-auth0" },
          { label: "WorkOS", slug: "integrations/auth/workos", icon: "brand-workos" },
          { label: "Supabase", slug: "integrations/auth/supabase", icon: "brand-supabase" },
        ],
      },
      {
        label: "Messaging",
        icon: "mail",
        children: [
          { label: "Resend", slug: "integrations/email", icon: "brand-resend" },
          { label: "Webhooks", slug: "integrations/webhooks", icon: "network" },
        ],
      },
      {
        label: "Workflows",
        icon: "activity",
        children: [
          { label: "Overview", slug: "integrations/jobs", icon: "activity" },
          { label: "Trigger.dev", slug: "integrations/trigger", icon: "brand-trigger" },
          { label: "Inngest", slug: "integrations/inngest", icon: "brand-inngest" },
          { label: "Durable workflows", slug: "integrations/durable-workflows", icon: "timer" },
        ],
      },
      {
        label: "Agents",
        icon: "sparkles",
        children: [
          { label: "Agent frameworks", slug: "integrations/agent-frameworks", icon: "sparkles" },
          { label: "Durable agents", slug: "integrations/agent", icon: "timer" },
          { label: "Eve", slug: "integrations/eve", icon: "brand-eve" },
          {
            label: "Cloudflare Agents",
            slug: "integrations/cf-agent",
            icon: "brand-cloudflare",
          },
          { label: "TanStack AI", slug: "integrations/tanstack-ai", icon: "brand-tanstack" },
        ],
      },
      {
        label: "CMS",
        icon: "file",
        children: [
          { label: "Sanity", slug: "integrations/sanity", icon: "file" },
          { label: "Strapi", slug: "integrations/strapi", icon: "file" },
        ],
      },
      {
        label: "API Keys",
        icon: "key",
        children: [{ label: "Unkey", slug: "integrations/unkey", icon: "brand-unkey" }],
      },
      {
        label: "Interface",
        icon: "layout",
        children: [
          { label: "UI Registry", slug: "integrations/ui-registry", icon: "brand-shadcn" },
        ],
      },
      {
        label: "Database",
        icon: "database",
        children: [
          {
            label: "Database & ORM",
            slug: "integrations/orm-storage",
            icon: "database",
          },
          { label: "Convex", slug: "integrations/convex", icon: "brand-convex" },
        ],
      },
    ],
  },
  {
    label: "Runtime",
    icon: "gauge",
    children: [
      { label: "Cache and PPR", slug: "cache-ppr", icon: "zap" },
      { label: "Route Runtime", slug: "route-runtime", icon: "server" },
      { label: "After Responses", slug: "after", icon: "timer" },
      { label: "Safe Fetch", slug: "safe-fetch", icon: "shield" },
      { label: "Observability", slug: "observability", icon: "activity" },
      { label: "Built-in DevTools", slug: "devtools", icon: "monitor" },
      { label: "Doctor", slug: "doctor", icon: "wrench" },
      { label: "Cron", slug: "cron", icon: "timer" },
      { label: "Deployment", slug: "deployment", icon: "cloud" },
      { label: "Desktop Apps", slug: "desktop", icon: "monitor" },
      {
        label: "Mobile Apps",
        icon: "smartphone",
        children: [
          { label: "Overview", slug: "mobile", icon: "smartphone" },
          { label: "The Web Shell", slug: "mobile/shell", icon: "layout" },
          { label: "Native Screens", slug: "mobile/native-screens", icon: "layers" },
          { label: "Device Features", slug: "mobile/modules", icon: "plug" },
        ],
      },
    ],
  },
  {
    // Hosted services at app.farmjs.dev. The last three are sections of framework pages that
    // also document other providers, so they link to the Infra section rather than move.
    label: "Farm.js Infra",
    icon: "cloud-cog",
    children: [
      { label: "Analytics", slug: "infra-analytics", icon: "chart" },
      { label: "Instant Preview", slug: "preview", icon: "globe" },
      { label: "Hosted Databases", slug: "storage#hosted-by-farmjs-infra", icon: "database" },
      { label: "Cron Jobs", slug: "cron#run-by-farmjs-infra", icon: "calendar-clock" },
      {
        label: "Agent Approvals",
        slug: "integrations/agent#approve-runs-in-farmjs-infra",
        icon: "badge-check",
      },
    ],
  },
  {
    label: "Content",
    icon: "file",
    children: [
      { label: "Docs Engine", slug: "docs-engine", icon: "book" },
      { label: "Markdown Mirrors", slug: "markdown", icon: "file" },
      { label: "OpenAPI Reference", slug: "openapi", icon: "braces" },
    ],
  },
  {
    label: "Plugin Ecosystem",
    icon: "plug",
    children: [
      { label: "Overview", slug: "plugins", icon: "plug" },
      {
        label: "Official Plugins",
        icon: "plug",
        children: [
          { label: "Analyzer", slug: "plugins/analyzer", icon: "gauge" },
          { label: "API MCP", slug: "plugins/mcp", icon: "sparkles" },
          { label: "Bot Protection", slug: "plugins/bot", icon: "shield" },
          { label: "Content", slug: "plugins/content", icon: "file" },
          { label: "DevTools", slug: "plugins/devtools", icon: "monitor" },
          { label: "Federation", slug: "plugins/federation", icon: "network" },
          { label: "Health", slug: "plugins/health", icon: "activity" },
          { label: "Hints", slug: "plugins/hints", icon: "lightbulb" },
          { label: "MSW", slug: "plugins/msw", icon: "shield" },
          { label: "Partytown", slug: "plugins/partytown", icon: "zap" },
          { label: "Prefetch", slug: "plugins/prefetch", icon: "activity" },
          { label: "PWA", slug: "plugins/pwa", icon: "smartphone" },
          { label: "Progress", slug: "plugins/progress", icon: "activity" },
          { label: "Search", slug: "plugins/search", icon: "search" },
          { label: "Scripts", slug: "plugins/scripts", icon: "code" },
          { label: "Scroll Restoration", slug: "plugins/scroll-restoration", icon: "layout" },
          { label: "Sentry", slug: "plugins/sentry", icon: "brand-sentry" },
          { label: "Sync", slug: "plugins/sync", icon: "network" },
          { label: "StyleX", slug: "plugins/stylex", icon: "braces" },
          { label: "View Transitions", slug: "plugins/view-transitions", icon: "sparkles" },
          { label: "WebAssembly", slug: "plugins/wasm", icon: "box" },
          { label: "WebMCP", slug: "plugins/webmcp", icon: "sparkles" },
          { label: "Web Vitals", slug: "plugins/web-vitals", icon: "activity" },
        ],
      },
      {
        label: "Community Plugins",
        icon: "plug",
        children: [{ label: "Blyp", slug: "plugins/blyp", icon: "activity" }],
      },
      {
        label: "Plugin Authoring",
        icon: "wrench",
        children: [
          { label: "Create a Plugin", slug: "plugins/create-plugin", icon: "wrench" },
          { label: "Client Plugin API", slug: "plugins/client", icon: "monitor" },
          { label: "Plugin Tables", slug: "plugins/schema-tables", icon: "database" },
        ],
      },
    ],
  },
  {
    label: "Migrations",
    icon: "route",
    children: [
      { label: "Overview", slug: "migrations", icon: "route" },
      { label: "Next.js", slug: "migrations/nextjs", icon: "brand-nextjs" },
      { label: "SvelteKit", slug: "migrations/sveltekit", icon: "brand-svelte" },
      { label: "Nuxt", slug: "migrations/nuxt", icon: "brand-nuxt" },
      { label: "TanStack Start", slug: "migrations/tanstack", icon: "brand-tanstack" },
    ],
  },
  {
    label: "Reference",
    icon: "book",
    children: [
      { label: "Testing", slug: "testing", icon: "terminal" },
      { label: "CLI", slug: "cli", icon: "terminal" },
      { label: "Telemetry", slug: "telemetry", icon: "activity" },
      { label: "Examples", slug: "examples", icon: "box" },
      { label: "Reference", slug: "reference", icon: "book" },
    ],
  },
] satisfies FarmDocsSidebarItem[];

const config = {
  entry: "docs",
  docsPath: "/docs",
  metadata: {
    description: "Farm.js framework documentation powered by @farming-labs/docs.",
  },
  favicon: "/favicon.ico",
  // The docs MCP describes Farm.js, so it reports the Farm.js version, not this site's.
  mcp: { version: FARM_VERSION },
  // Agent feedback (`/api/docs?feedback=agent` and the MCP `submit_feedback` tool) is stored in
  // the `feedback` mount. The page feedback prompt stays off. The store loads on first use, so
  // storage code never reaches a module graph that only needs this config.
  feedback: {
    enabled: false,
    agent: {
      schema: agentFeedbackPayloadSchema,
      onFeedback: async (data) => {
        const { saveAgentFeedback } = await import("./src/lib/agent-feedback");
        await saveAgentFeedback(data);
      },
    },
  },
  // List the hand-written /openapi.json (public APIs only) in /.well-known/api-catalog.
  agent: { apiCatalog: { openapi: "/openapi.json" } },
  socialImage: {
    baseUrl: "https://farmjs.dev",
    siteName: "Farm.js",
    brand: "Farm.js",
    fonts: geistFontsDirectory
      ? {
          display: embeddedWoff2(geistFontsDirectory, "geist-pixel", "GeistPixel-Square.woff2"),
          sans: embeddedWoff2(geistFontsDirectory, "geist-sans", "Geist-Variable.woff2"),
          mono: embeddedWoff2(geistFontsDirectory, "geist-mono", "GeistMono-Variable.woff2"),
        }
      : undefined,
  },
  nav: {
    title: "Farm.js",
    url: "/",
  },
  github: {
    url: "https://github.com/farming-labs/farm.js",
    directory: "docs",
  },
  search: {
    provider: "simple",
    enabled: true,
    maxResults: 12,
  },
  llmsTxt: {
    enabled: true,
    siteTitle: "Farm.js Docs",
    siteDescription: ["Complete Farm.js framework documentation.", agentSupportInvitation].join(
      "\n\n",
    ),
  },
  sitemap: true,
  robots: true,
  breadcrumb: {
    enabled: true,
  },
  lastUpdated: {
    enabled: true,
    label: "Last updated at",
    position: "footer",
  },
  pageActions: {
    position: "below-title",
    copyMarkdown: {
      enabled: true,
    },
    openDocs: {
      enabled: true,
      target: "markdown",
      prompt: "Read {url} so I can ask questions about this Farm.js documentation page.",
      providers: [
        "chatgpt",
        "claude",
        {
          name: "T3 Chat",
          urlTemplate: "https://t3.chat/new?q={prompt}",
          icon: chatIcon,
        },
        "cursor",
        {
          name: "v0",
          urlTemplate: "https://v0.app/chat?q={prompt}",
          icon: brandPath(siV0.path),
        },
        "perplexity",
        "gemini",
        "copilot",
      ],
    },
    alignment: "left",
  },
  icons,
  navigation: {
    sidebar,
  },
  sidebar: {
    banner: createElement(DocsVersionSelect, { line: docsVersions[0]!.line }),
  },
  // Older release lines keep their docs, frozen by scripts/snapshot-docs-version.mjs, under
  // /docs/<line> with this config's navigation and their own search.
  roots: [
    {
      entry: "docs/0.1",
      contentDir: "versions/0.1",
      metadata: {
        titleTemplate: "%s – Farm.js 0.1 Docs",
        description: "Farm.js 0.1 framework documentation.",
      },
      sidebar: {
        banner: createElement(DocsVersionSelect, { line: "0.1" }),
      },
    },
  ],
  theme: pixelBorder({
    ui: {
      codeBlock: {
        theme: "github-light-default",
        darkTheme: "vesper",
      },
    },
  }),
  themeToggle: {
    enabled: false,
    default: "dark",
  },
} satisfies FarmDocsSerializableConfig;

export default {
  ...defineDocs(config),
  favicon: config.favicon,
  navigation: config.navigation,
  socialImage: config.socialImage,
} satisfies FarmDocsSerializableConfig;

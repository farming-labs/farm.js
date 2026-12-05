---
title: "Fonts"
description: "Load local and remote fonts as self-hosted, hashed Farm.js assets without runtime loader code."
---

# Fonts

Farm.js compiles font declarations into ordinary CSS and content-hashed assets. The loader call is removed from the application bundle, so it adds no browser runtime and does not require inline styles or `dangerouslySetInnerHTML`.

## Local fonts

Call `localFont` at module scope in a layout or page. The source can be relative to that module or a package font specifier.

```tsx title="src/app/layout.tsx"
import { localFont } from "@farm.js/core/font";

const geist = localFont({
  src: "geist/dist/fonts/geist-sans/Geist-Variable.woff2",
  family: "Geist Sans",
  weight: "100 900",
  variable: "--font-geist-sans",
  fallback: ["system-ui", "sans-serif"],
});

const geistMono = localFont({
  src: "geist/dist/fonts/geist-mono/GeistMono-Variable.woff2",
  family: "Geist Mono",
  weight: "100 900",
  variable: "--font-geist-mono",
  fallback: ["ui-monospace", "monospace"],
});

export default function RootLayout({ children }) {
  return (
    <main className={`${geist.variable} ${geistMono.variable} ${geist.className}`}>{children}</main>
  );
}
```

Farm.js emits the font with a content hash, generates its `@font-face`, and adds a preload hint by default. `display` defaults to `"swap"`.

Pages that render outside the layout's React tree, such as built-in Farm.js Docs, use the fonts the
layout applies. Farm.js reads them from the layout when it compiles it for the server: `body` is the
font whose `className` the layout applies, and `code` is the first other applied font whose
fallback stack ends in `monospace`. A layout that applies only variables gets its first font that
is not monospace as `body`.

To choose the roles yourself, export `fonts` from the layout. It replaces what Farm.js reads:

```tsx title="src/app/layout.tsx"
import { defineLayoutFonts } from "@farm.js/core/font";

export const fonts = defineLayoutFonts({ body: geist, code: geistMono });
```

Resolution runs from the root toward the nearest layout, and a nearer layout overrides only the
roles it has. For example, a `/docs/layout.tsx` can replace `body` while continuing to inherit
`code` from the root layout.

### Fonts in `public`

An absolute URL beginning with `/` resolves from Farm.js's configured `publicDir`:

```tsx title="src/app/layout.tsx"
const geist = localFont({
  src: "/fonts/Geist-Variable.woff2",
  family: "Geist Sans",
  weight: "100 900",
  variable: "--font-geist-sans",
});
```

For example, the source above reads `public/fonts/Geist-Variable.woff2`. Farm.js generates the CSS and preload hint but keeps the public URL, so it does not emit a duplicate font asset. Use a relative or package source when you want Farm.js to create a content-hashed filename.

## Multiple weights and styles

Use explicit sources when one family has more than one file.

```ts
const editorial = localFont({
  family: "Editorial",
  src: [
    { path: "./Editorial-Regular.woff2", weight: 400 },
    { path: "./Editorial-Bold.woff2", weight: 700 },
    { path: "./Editorial-Italic.woff2", weight: 400, style: "italic" },
  ],
  variable: "--font-editorial",
});
```

Set `preload: false` for sources that are not needed above the fold or are only used on a narrow route.
The global preload manager keeps at most two font hints by default and reports excess hints during
rendering; configure the budget under `performance.preload` in `farm.config.ts`.

### Split by character range

A font that covers many scripts can ship as one file per character range. Give each source a
`unicodeRange`, and set `preload: false` on the ranges most pages never use:

```ts
const brand = localFont({
  family: "Brand Sans",
  weight: "100 900",
  src: [
    { path: "./BrandSans-Latin.woff2", unicodeRange: "U+0000-00FF, U+2000-206F" },
    {
      path: "./BrandSans-Extended.woff2",
      unicodeRange: "U+0100-024F, U+0370-04FF",
      preload: false,
    },
  ],
});
```

Every range keeps its `@font-face`, so the browser downloads a range without a preload only when a
page renders one of its characters. A source's `preload` defaults to the family's `preload`.

## Remote fonts

`remoteFont` downloads the file during the build and serves it from the application by default. The browser does not contact the original font host.

```ts
import { remoteFont } from "@farm.js/core/font";

const brand = remoteFont({
  src: "https://fonts.example.com/brand.woff2",
  family: "Brand Sans",
  weight: "100 900",
  variable: "--font-brand",
  integrity: "sha384-BASE64_DIGEST",
});
```

Remote sources must use HTTPS. Add `integrity` when the host publishes a stable file so Farm.js can reject unexpected bytes. Builds fail clearly when a self-hosted remote font cannot be downloaded or does not match its integrity value.

Pass a direct `.woff2`, `.woff`, `.ttf`, or `.otf` URL, not a provider stylesheet URL. For Geist, installing the `geist` package and using `localFont` keeps the font version in the lockfile. For Google Fonts, download the licensed font files into the project or use their direct font-file URLs with `remoteFont`.

If a license or hosting policy requires the browser to retain the original URL, opt into external loading:

```ts
const partner = remoteFont({
  src: "https://cdn.example.com/partner.woff2",
  family: "Partner Sans",
  strategy: "external",
});
```

## Fonts from a package

A package can ship its own font declarations, so an app imports a ready font in one line:

```tsx title="src/app/layout.tsx"
import { BrandSans } from "brand-fonts/farm/sans";

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={BrandSans.variable}>
      <body className={BrandSans.className}>{children}</body>
    </html>
  );
}
```

The package exports a module that calls `localFont` at module scope, with `src` relative to that module:

```js title="node_modules/brand-fonts/farm/sans.js"
import { localFont } from "@farm.js/core/font";

export const BrandSans = localFont({
  src: "../fonts/BrandSans-Variable.woff2",
  family: "Brand Sans",
  weight: "100 900",
  variable: "--font-brand-sans",
});
```

Farm.js finds packages that import `@farm.js/core/font` and compiles them with the app's own modules, on the server and in the browser, in development and in production builds. Ship the module as ES module JavaScript and list `@farm.js/core` as a peer dependency.

## Returned values

Every loader returns:

- `className`, which applies the generated font stack
- `variable`, which defines the configured CSS custom property, or an empty string when none was configured
- `style`, an inline-style compatible object containing `fontFamily` and any fixed style or weight
- `preloads`, compiled resource metadata used by layout-aware framework surfaces

The options must be static and the call must initialize a module-scope variable. This lets Farm.js resolve files, validate remote URLs, deduplicate identical declarations, generate CSS, and assign assets to the build before application code runs.

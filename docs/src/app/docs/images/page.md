---
title: "Images"
description: "Render responsive images with static dimensions, blur placeholders, secure remote optimization, and deployment-native providers."
section: "Core"
---

# Images

Farm.js turns local image imports into typed image metadata and serves responsive variants through one secure optimizer URL.

## Static images

Import PNG, JPEG, GIF, WebP, AVIF, or SVG files and pass the import directly to `Image`. Farm.js reads the dimensions at build time, emits the original file as a public asset, and generates a small blur placeholder. An SVG takes its size from its `width` and `height` attributes, or its `viewBox`, and is served as it is, with no placeholder and no optimized variants.

**src/app/products/page.tsx**

```tsx
import Image from "@farm.js/core/image";
import jacket from "./jacket.png";

export default function ProductsPage() {
  return (
    <Image
      src={jacket}
      alt="Green field jacket"
      placeholder="blur"
      sizes="(max-width: 768px) 100vw, 50vw"
    />
  );
}
```

Farm.js provides static image declarations directly from `@farm.js/core`, so image imports are typed as `StaticImageData` without generating an application file. The metadata includes `src`, `width`, `height`, and `blurDataURL`. Import with `?url` when a library needs only the original asset URL, such as an `<img>` or a CSS `url()`:

```ts
import jacketUrl from "./jacket.png?url";
import logoUrl from "./logo.svg?url";
```

## Files and remote URLs

A string source cannot provide dimensions at build time, so pass `width` and `height` explicitly. These values reserve layout space; the optimizer never enlarges the source image.

```tsx
import { Image } from "@farm.js/core/image";

export function Avatar() {
  return (
    <Image
      src="https://images.example.com/people/ada.jpg"
      alt="Ada Lovelace"
      width={640}
      height={640}
      quality={80}
    />
  );
}
```

Remote images are denied until their origin matches `remotePatterns` or the legacy `domains` list.

**farm.config.ts**

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.example.com",
        pathname: "/people/**",
      },
    ],
    qualities: [60, 75, 80, 90],
  },
});
```

Protocol, hostname, port, pathname, and search constraints are all checked when present. Prefer the narrowest pattern your application can use.

## Responsive layouts

Use `sizes` when the rendered width changes with the layout. Farm.js produces width descriptors from `imageSizes` and `deviceSizes`; the browser chooses the smallest suitable response.

```tsx
<Image
  src={jacket}
  alt="Green field jacket"
  sizes="(max-width: 640px) 100vw, (max-width: 1200px) 60vw, 720px"
/>
```

Use `fill` when a parent owns the aspect ratio. The parent must establish positioning and stable dimensions.

```tsx
<div style={{ position: "relative", aspectRatio: "4 / 3" }}>
  <Image src={jacket} alt="Green field jacket" fill sizes="50vw" />
</div>
```

## Loading behavior

Images are lazy-loaded and asynchronously decoded by default. Set `preload` only for a likely largest-contentful-paint image; Farm.js gives it eager loading, high fetch priority, and React preload metadata.

```tsx
<Image src={jacket} alt="Green field jacket" preload sizes="100vw" />
```

The global preload manager keeps one image hint by default, prioritizing the hint marked high before
ordinary React-generated hints. Excess hints are reported and removed without removing the image
elements themselves. Configure or audit the budget with `performance.preload` in `farm.config.ts`.

`placeholder="blur"` uses the placeholder generated for a static import. A string source must provide `blurDataURL` explicitly. Use `unoptimized` to preserve the original URL for a particular image.

## Other renderers

`Image` is a React component. A renderer of your own can build its `Image` from `resolveImageAttributes()` in `@farm.js/core/renderer-client`, which takes the same options and returns the same attributes without loading React. The attributes are named as React names them (`srcSet`, `fetchPriority`, and a `style` object with camelCased keys), as a renderer's `createElement()` takes them. See [Custom renderers](/docs/renderers/custom#images).

## Configuration

Optimization on Node, Vercel, Netlify, and in development uses [Sharp](https://sharp.pixelplumbing.com/), which the app installs:

```bash
pnpm add sharp
```

Without it, `provider: "auto"` turns optimization off for that run, as if `provider` were
`"none"`: `Image` emits original URLs, the optimizer endpoint is not mounted, and Farm.js logs the
install command once at dev startup and build. `provider: "node"` requires Sharp and fails dev
startup and the build when it is missing. Static imports also skip their blur placeholder without
Sharp.

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  images: {
    provider: "auto",
    path: "/_farm/image",
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    qualities: [75, 90],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 60,
    maximumResponseBody: "10mb",
    maximumRedirects: 3,
    localPatterns: [{ pathname: "/assets/**" }],
  },
});
```

| Option                | Behavior                                                                                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`            | `auto` uses Sharp on Node, Vercel, and Netlify, and Cloudflare Images on Cloudflare. Use `none` to disable optimization.                                                                                                                           |
| `path`                | Root-relative optimizer endpoint used by `Image` and the server runtime. URLs, dot segments, backslashes, and encoded separators are rejected.                                                                                                     |
| `deviceSizes`         | Responsive viewport widths accepted by the endpoint.                                                                                                                                                                                               |
| `imageSizes`          | Smaller fixed image widths accepted by the endpoint.                                                                                                                                                                                               |
| `qualities`           | Quality allowlist. `Image` selects the nearest configured value. Sharp encodes AVIF with up to 20 less, which still shows more detail than WebP.                                                                                                   |
| `formats`             | Preferred modern output formats, negotiated through the request `Accept` header and its quality values. The default is WebP. AVIF files are usually smaller, but the first visitor of an image waits longer.                                       |
| `minimumCacheTTL`     | Seconds for which browsers and the server use an optimized image as it is. Then the server reads the source again, and encodes it again if it changed. Browsers may show the image they have for as long again, at least a minute, while they ask. |
| `maximumResponseBody` | Maximum source and transformed body size. Accepts bytes or values such as `"10mb"`.                                                                                                                                                                |
| `maximumRedirects`    | Maximum remote redirects; every destination is checked again.                                                                                                                                                                                      |
| `localPatterns`       | Allowed same-origin paths. The default is `/**`.                                                                                                                                                                                                   |
| `remotePatterns`      | Allowed remote protocols, hostnames, ports, paths, and queries.                                                                                                                                                                                    |

While the host of a source image is down or overloaded, the server keeps sending the optimized image it has, and asks the host again within a minute. An image its host no longer has is gone here, too.

Animated GIF and WebP images stay animated. With AVIF in `formats`, Sharp still encodes them as WebP or GIF.

Pass a `loader` prop when an application already uses an image CDN. The loader receives `src`, `width`, and the configured `quality` and must return the final URL.

## Security model

The optimizer accepts only configured widths and qualities.

### Fetching sources

When the optimizer fetches a source:

- **Credentials.** It does not forward browser cookies or authorization headers.
- **Local sources.** It fetches a local source as an anonymous visitor. On a Node server, where it connects to itself, middleware sees a placeholder client address instead of `127.0.0.1`, so an IP allowlist that trusts loopback does not admit it.
- **Body size.** It limits response bodies. An oversized source returns `413` whether its size is declared in `Content-Length` or discovered while reading. Farm.js cancels the source without waiting for cleanup; a failed cleanup cannot replace that response with a `500`.
- **File type.** It checks file signatures instead of trusting `Content-Type`.
- **Redirects.** It revalidates redirect destinations.
- **Private networks.** It blocks loopback, link-local, and private network targets.

Remote sources are fetched with [`safeFetch`](/docs/safe-fetch), which checks each address when it connects and on every redirect. On Node, Farm.js validates the DNS addresses used by the actual image connection, so a hostname cannot switch to a private target between an earlier check and the fetch. On Bun, where that check can't run, each hop's addresses are checked before the request instead.

### Serving responses

Every optimized response carries `Content-Security-Policy: default-src 'none'; sandbox` and `X-Content-Type-Options: nosniff`. A transformer's result (including Cloudflare's) is served only when it is a single PNG, JPEG, GIF, WebP, or AVIF type and its bytes match that type.

Formats explicitly rejected with `q=0` are never emitted. Farm.js uses the configured format order to break equal-quality ties and keeps the source format when the client only sends wildcard ranges.

### Allowing SVG and private networks

SVG optimization and private-network sources are disabled by default. Each has an option that turns it on:

- `dangerouslyAllowSVG` lets SVG through under the same response policy but should still be enabled only for trusted files.
- `dangerouslyAllowLocalIP` is intended for controlled private deployments and weakens SSRF protection.

## Deployment providers

- Node, Vercel, and Netlify use Sharp. Farm.js packages the app's installed native runtime with production output.
  With the four threads that Node.js starts with, it encodes up to three images at once, so that scripts and
  pages do not wait for them. A server with more processors can encode more when you start it with a larger
  `UV_THREADPOOL_SIZE`, such as `16`.
- Cloudflare presets use the platform image transform API and do not include Sharp.
- Development uses Sharp so local behavior is deterministic across deployment targets, so a
  Cloudflare app installs Sharp too when it wants optimized images in `farm dev`.
- `provider: "none"` emits original image URLs and does not mount the optimizer endpoint.

The optimizer forwards request cancellation to source fetching and returns sanitized errors. Unexpected details stay in server logs.

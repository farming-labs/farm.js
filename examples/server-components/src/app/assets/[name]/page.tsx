import type { PageProps } from "@farm.js/core";

// `/assets` belongs to the app: a page here and the files in public/assets are both served.
export default function AssetPage({ params }: PageProps<"/assets/[name]">) {
  return <h1>Asset {params.name}</h1>;
}

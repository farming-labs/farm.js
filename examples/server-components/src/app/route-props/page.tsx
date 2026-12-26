import type { Metadata, PageProps } from "@farm.js/core";
import { ShowProps } from "./show-props";

export function generateMetadata({ path, middleware }: PageProps): Metadata {
  return { title: `${path} for ${middleware?.data.get("reader")?.name}` };
}

export default function RoutePropsPage(props: PageProps) {
  return (
    <section>
      <h1>Route props</h1>
      <ShowProps {...props} />
      <a href="/route-props/client?q=two">Client page</a>
    </section>
  );
}

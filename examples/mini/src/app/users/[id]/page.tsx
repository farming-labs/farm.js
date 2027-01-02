import type { PageProps } from "@farm.js/mini/node";

type Props = PageProps<"/users/[id]">;

export function generateMetadata({ params }: Props) {
  return { title: `User ${params.id}` };
}

export function generateStaticParams() {
  return [{ id: "ada" }];
}

export default function User({ params }: Props) {
  return (
    <main>
      <h1>User {params.id}</h1>
      <a href="/">Example docs</a>
    </main>
  );
}

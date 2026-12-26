export const dynamic = "force-dynamic";

export default function BrokenPage(): never {
  throw new Error("This page always fails.");
}

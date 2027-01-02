export const metadata = {
  title: "Page not found",
  description: "The page may have moved.",
};

export default function NotFound() {
  return (
    <main>
      <h1>{metadata.title}</h1>
      <p>{metadata.description}</p>
    </main>
  );
}

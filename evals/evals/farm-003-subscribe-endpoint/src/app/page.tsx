import type { FormEvent } from "react";

async function subscribe(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const email = new FormData(event.currentTarget).get("email");
  await fetch("/api/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
}

export default function HomePage() {
  return (
    <main>
      <h1>Field Notes</h1>
      <p>Get new posts by email.</p>
      <form onSubmit={subscribe}>
        <label>
          Email <input type="email" name="email" required />
        </label>
        <button type="submit">Subscribe</button>
      </form>
    </main>
  );
}

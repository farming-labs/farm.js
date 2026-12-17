// Keep gates on globalThis so the release reaches the waiting render on any runtime.
interface Gate {
  promise: Promise<void>;
  release(): void;
  limit: ReturnType<typeof setTimeout>;
}

const key = Symbol.for("farm.contract.stream-gate");
// A failed navigation can leave either a waiting render or an unclaimed release.
const HOLD_LIMIT_MS = 30_000;

function gates(): Map<string, Gate> {
  const store = globalThis as { [key]?: Map<string, Gate> };
  return (store[key] ??= new Map());
}

function gate(token: string): Gate {
  let entry = gates().get(token);
  if (!entry) {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => (release = resolve));
    const limit = setTimeout(() => {
      gates().delete(token);
      release();
    }, HOLD_LIMIT_MS);
    entry = { promise, release, limit };
    gates().set(token, entry);
  }
  return entry;
}

/** Resolves once `token` is released, whether the release came first or comes later. */
function heldUntilReleased(token: string): Promise<void> {
  const entry = gate(token);
  return entry.promise.finally(() => {
    clearTimeout(entry.limit);
    if (gates().get(token) === entry) gates().delete(token);
  });
}

const TOKEN = /^[a-zA-Z0-9_-]{1,80}$/;
export type StreamSearchParams = Promise<Record<string, string | string[] | undefined>>;

// Tests hold the content until a second request releases it. Ordinary visits keep the demo delay.
export async function waitForStream(searchParams: StreamSearchParams): Promise<void> {
  const { hold, release } = await searchParams;
  if (typeof release === "string" && TOKEN.test(release)) gate(release).release();
  if (typeof hold === "string" && TOKEN.test(hold)) return heldUntilReleased(hold);
  await new Promise((resolve) => setTimeout(resolve, 800));
}

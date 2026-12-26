// Kept apart from `./endpoint`, which loads better-call and, through its index, all of zod. The API
// runtime only has to recognize a failure, and every production build and server loads it.

// A linked app's routes run their own copy of this module under Vite's SSR runner, while the
// API runtime that catches the failure is core's Node copy, so `instanceof` misses across them.
const ENDPOINT_FAILURE_SYMBOL = Symbol.for("farm.endpoint.failure");

export class EndpointFailure<TCode extends string = string, TData = unknown> extends Error {
  readonly code: TCode;
  readonly data: TData;
  readonly status: number;

  constructor(
    code: TCode,
    data: TData,
    options: {
      status: number;
      message: string;
    },
  ) {
    super(options.message);
    this.name = "EndpointFailure";
    this.code = code;
    this.data = data;
    this.status = options.status;

    Object.defineProperty(this, ENDPOINT_FAILURE_SYMBOL, { value: true, enumerable: false });
  }
}

export function isEndpointFailure(value: unknown): value is EndpointFailure<string, unknown> {
  if (value instanceof EndpointFailure) return true;
  if (!value || typeof value !== "object") return false;

  const candidate = value as Partial<EndpointFailure> & { [ENDPOINT_FAILURE_SYMBOL]?: unknown };
  return (
    candidate[ENDPOINT_FAILURE_SYMBOL] === true &&
    typeof candidate.code === "string" &&
    Number.isInteger(candidate.status) &&
    candidate.status! >= 400 &&
    candidate.status! <= 599
  );
}

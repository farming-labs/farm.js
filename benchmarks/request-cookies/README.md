# Request cookie parsing

Run `node benchmarks/request-cookies/run.mjs [base-commit]` from the repository root with Node 22.13+.
No build or dependency install is needed. The script strips types from
`packages/farm/src/request-cookies.ts` at the working tree and at the base commit (default
`9a62f4594`), checks that both return the same cookies for every workload and a set of edge cases,
then times `parseRequestCookieHeader` in 20 interleaved rounds after one warmup batch.

Two copies of the baseline run alongside the current parser, so the gap between them is the noise
floor. Results are nanoseconds per parse of one `Cookie` header, not request or response latency.

Workloads:

- **plain, 12 cookies**: a session cookie plus common analytics, consent and preference cookies.
- **encoded, 4 cookies**: every name or value needs URI decoding, including one malformed value.
- **plain, 1 cookie**: a single short cookie.

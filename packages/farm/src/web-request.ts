/**
 * Unwraps a lazy adapter wrapper (such as srvx's `NodeRequest`) to its underlying
 * native Web `Request` only when a caller is about to pass it to `new Request(...)`.
 */
export function toNativeWebRequest(request: Request): Request {
  const underlying = (request as Request & { _request?: Request })._request;
  return underlying ?? request;
}

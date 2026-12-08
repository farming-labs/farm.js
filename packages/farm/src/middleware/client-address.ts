/**
 * @internal The caller's address for a middleware request.
 *
 * Middleware reads a Web Request in development and production, whose `socket.remoteAddress` Farm.js
 * sets from the connection, or from the last `X-Forwarded-For` hop under `server.trustProxy`
 * (withFarmRequestClientAddress). It is undefined when the runtime doesn't know the address.
 */
export function getFarmMiddlewareClientAddress(request: unknown): string | undefined {
  return (request as { socket?: { remoteAddress?: string } } | undefined)?.socket?.remoteAddress;
}

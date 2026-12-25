import type { Readable } from "node:stream";

/**
 * Prepares a stream for `Readable.toWeb`. When a reader cancels right after it asked for more, Node
 * (every 22 release, and 24 before its fix) still emits the destroyed stream's buffered data, and
 * the adapter passes it to a closed controller. That throws where nothing can catch it, so a client
 * that leaves mid-response ends the process. A paused stream emits nothing more.
 */
export function pauseOnDestroy<T extends Readable>(stream: T): T {
  const destroy = stream._destroy;
  stream._destroy = function (this: T, error, callback) {
    this.pause();
    destroy.call(this, error, callback);
  };
  return stream;
}

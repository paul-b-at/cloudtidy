// What the page has seen of the files, so that a second look needs no second drawing. No React in here.
import type { PeekView } from '../../src/web/api';
import type { Server } from './server';

export type Peek = PeekView | { url: string };
/** A picture is up to half a megabyte. */
const KEEP = 60;

export class Peeks {
  /** The one looked at last is the last one. */
  private known = new Map<string, Promise<Peek>>();
  constructor(private server: Server) {}
  /** Never fails: what went wrong is what there is to see. */
  get(id: string): Promise<Peek> {
    const peek = this.known.get(id) ?? this.ask(id);
    this.known.delete(id);
    this.known.set(id, peek);
    for (const [old, p] of this.known) {
      if (this.known.size <= KEEP) break;
      this.known.delete(old);
      void p.then(x => 'url' in x && URL.revokeObjectURL(x.url));
    }
    return peek;
  }
  private async ask(id: string): Promise<Peek> {
    try {
      const x = await this.server.peek(id);
      return x instanceof Blob ? { url: URL.createObjectURL(x) } : x;
    } catch (e) {
      this.known.delete(id); // the next look may work
      return { why: (e as Error).message || 'cloudtidy is not running any more' };
    }
  }
}

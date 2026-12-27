// How the page talks to the server: the key of this tab goes with every call.
import type { Calls, PeekCall, PeekView, RunLine } from '../../src/web/api';

/** The server is gone: ended with Ctrl-C, or unused for too long. */
export class Ended extends Error {}
export type Done = Extract<RunLine, { type: 'done' }>;

export class Server {
  constructor(
    private key: string,
    /** Tests: where it is, and who asks. A browser says that by itself. */
    private from: { url: string; headers: Record<string, string> } = { url: '', headers: {} },
  ) {}
  private async ask(name: string, body: unknown): Promise<Response> {
    const r = await fetch(`${this.from.url}/api/${name}`, {
      method: 'POST',
      headers: { ...this.from.headers, 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
      body: JSON.stringify(body),
    }).catch(() => {
      throw new Ended();
    });
    if (r.ok) return r;
    const { error } = (await r.json().catch(() => ({ error: 'Something went wrong.' }))) as { error: string };
    throw Error(error);
  }
  async call<K extends keyof Calls>(name: K, body: Calls[K][0]): Promise<Calls[K][1]> {
    return (await this.ask(name, body)).json() as Promise<Calls[K][1]>;
  }
  /** A picture of the first page, or the first lines, or why there is neither. */
  async peek(id: string): Promise<Blob | PeekView> {
    const r = await this.ask('peek', { id } satisfies PeekCall);
    return r.headers.get('content-type') === 'image/png' ? r.blob() : (r.json() as Promise<PeekView>);
  }
  /** A preview or a sort: `line` gets everything it says, and the last line comes back. */
  async run(name: 'preview' | 'sort', body: unknown, line: (l: RunLine) => void): Promise<Done> {
    const reader = (await this.ask(name, body)).body!.getReader(),
      decoder = new TextDecoder();
    let rest = '',
      done: Done | null = null;
    for (;;) {
      const chunk = await reader.read().catch(() => {
        throw new Ended();
      });
      if (chunk.done) break;
      const lines = (rest + decoder.decode(chunk.value, { stream: true })).split('\n');
      rest = lines.pop()!;
      for (const text of lines) {
        const l = JSON.parse(text) as RunLine;
        if (l.type === 'error') throw Error(l.text);
        if (l.type === 'done') done = l;
        else line(l);
      }
    }
    if (!done) throw new Ended();
    return done;
  }
}

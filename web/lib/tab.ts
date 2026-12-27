import type { Start } from '../../src/web/api';
import { Server } from './server';

const KEPT = 'cloudtidy';
/** Swaps the token in the address for the key of this tab. A reload finds the key again. */
export async function start(): Promise<{ info: Start; server: Server }> {
  const token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  if (token) sessionStorage.setItem(KEPT, JSON.stringify(await new Server('').call('start', { token })));
  const info = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Start | null;
  if (!info) throw Error('Open this page from the terminal: cloudtidy open');
  const server = new Server(info.key);
  await server.call('alive', {});
  return { info, server };
}

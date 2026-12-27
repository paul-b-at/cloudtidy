import type { Config } from '../config';
import { acquireLock, type Lock } from '../lock';
import type { Settings } from '../settings';
import { stateFiles } from '../state';
import { BusyError, type Parsed, type Spec, type Where } from '../ui';

/** `demo`: the practice folder (`--demo`). `file`: set by `--config`. */
export interface Context extends Where {
  settings: Settings;
  config: Config;
}
export interface Command extends Spec {
  name: string;
  /** After the name, for the first line of the help. */
  args?: string;
  /** One line for `cloudtidy --help`. */
  summary: string;
  /** What the options do. At most 80 columns. */
  help: string;
  run(c: Context, a: Parsed): Promise<void>;
}
/** While it works, no other run can move files. */
export async function locked<T>(config: Config, work: () => Promise<T>): Promise<T> {
  const lock: Lock | null = await acquireLock(stateFiles(config).lock, { waitMs: config.lockWaitMs });
  if (!lock) throw new BusyError();
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

import { rating } from './classifier';
import type { Config } from './config';
import { show } from './report';
import { configFingerprint, DecisionCache, stateFiles } from './state';

export interface FolderStats {
  /** null: the model found no folder (review, or a picture). */ folder: string | null;
  files: number;
  average: number;
  lowest: number;
  doubts: Record<string, number>;
}
export interface ModelStats {
  decided: number;
  byRule: number;
  unrated: number;
  folders: FolderStats[];
  files: { file: string; folder: string | null; reason: string; confidence: number; doubt?: string }[];
}
/** How sure the model says it was, per folder, from the decision cache: previews count, every file counts once, and a change to the config or the helpers starts again. */
export async function modelStats(config: Config): Promise<ModelStats> {
  const all = (await DecisionCache.load(stateFiles(config).cache, await configFingerprint(config))).list(),
    byRule = all.filter(e => e.tier === 'rule').length;
  const files = all
    .flatMap(e => {
      const { confidence, doubt } = rating(e);
      return confidence === undefined
        ? []
        : [
            {
              file: e.file,
              folder: config.routes.find(r => r.id === e.route)?.folder ?? null,
              reason: e.reason,
              confidence,
              ...(doubt ? { doubt } : {}),
            },
          ];
    })
    .sort((a, b) => a.confidence - b.confidence || (a.file < b.file ? -1 : 1));
  const folders = [...new Set(files.map(f => f.folder))]
    .map(folder => {
      const own = files.filter(f => f.folder === folder),
        doubts: Record<string, number> = {};
      for (const f of own) if (f.doubt) doubts[f.doubt] = (doubts[f.doubt] ?? 0) + 1;
      return {
        folder,
        files: own.length,
        average: Math.round(own.reduce((n, f) => n + f.confidence, 0) / own.length),
        lowest: own[0]!.confidence,
        doubts,
      };
    })
    .sort((a, b) => b.average - a.average);
  return { decided: all.length, byRule, unrated: all.length - byRule - files.length, folders, files };
}
export function statsLines(s: ModelStats, verbose: boolean): string[] {
  const head = `${s.decided} files decided: ${s.byRule} by a rule, ${s.files.length} rated by the model, ${s.unrated} without a rating.`;
  if (!s.files.length) return [head];
  const pct = (n: number) => `${n} %`.padStart(7),
    doubts = (d: Record<string, number>) =>
      Object.entries(d)
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${n} x ${k}`)
        .join(', ');
  return [
    head,
    'files average  lowest',
    ...s.folders.map(f =>
      `${String(f.files).padStart(5)} ${pct(f.average)} ${pct(f.lowest)}  ${(f.folder ?? 'no folder').padEnd(34)}${doubts(f.doubts)}`.trimEnd(),
    ),
    ...(verbose
      ? [
          '',
          ...s.files.map(f =>
            show(
              `${pct(f.confidence)}  ${f.file}  →  ${f.folder ?? 'no folder'}   [${f.reason}${f.doubt ? `, ${f.doubt}` : ''}]`,
            ),
          ),
        ]
      : []),
  ];
}

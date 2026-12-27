export const REPO = 'https://github.com/paul-b-at/cloudtidy';
const doc = (name: string) => `${REPO}/blob/main/docs/${name}.md`;

export const links = {
  repo: REPO,
  readme: `${REPO}#readme`,
  changes: `${REPO}/blob/main/CHANGELOG.md`,
  issues: `${REPO}/issues`,
  security: `${REPO}/blob/main/SECURITY.md`,
  licence: `${REPO}/blob/main/LICENSE`,
  sources: `${REPO}/blob/main/demo/SOURCES.md`,
  commands: doc('commands'),
  settings: doc('configuration'),
  how: doc('how-it-works'),
  safety: doc('safety'),
  problems: doc('troubleshooting'),
} as const;

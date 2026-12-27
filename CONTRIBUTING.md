# Contributing

Bug reports and ideas are welcome as issues. For a security problem see [SECURITY.md](SECURITY.md).

**Never send a real document.** Describe it, or invent one that shows the same problem. `./cloudtidy explain <file> --json` shows what decided, without the text of the document; remove names from the output before you post it.

## Changing something

1. [docs/development.md](docs/development.md) has the commands and the structure, [CLAUDE.md](CLAUDE.md) the rules that must hold and the pitfalls.
2. Try things out with `--demo`, never on your own files.
3. `bun run typecheck`, `bun run lint` and `bun test` have to pass. A fix needs a test that fails without it.
4. After changing rules, prompts or helpers, run `bun run eval:fixtures` on a Mac with Apple Intelligence and write the result into the pull request.
5. Update the page in `docs/` and [CHANGELOG.md](CHANGELOG.md) if people notice the change.

Rules for one country, firm or school belong in your own settings or in a preset, not in the defaults. Test documents have to be invented or freely licensed.

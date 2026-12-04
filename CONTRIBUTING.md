# Contributing

Thanks for helping state-art.

1. Open an issue or describe the change before a large pull request.
2. Add a test that fails without your change.
3. Run `bun run check` (typecheck + tests).
4. Keep user-visible changes in `CHANGELOG.md` under `## Unreleased`.
5. For a release, run `bun run bump <patch|minor|major>`; it updates every manifest, the README badge, the changelog and `CHECKSUMS.txt`.

Charts and examples must stay generic: no private project names, paths or data.

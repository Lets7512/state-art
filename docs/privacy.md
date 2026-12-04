# Privacy

- **Local by default.** The engine reads files, hashes line ranges and writes `.state-art/`. It does not execute or import your code, start a build, or load anything from the network.
- **No telemetry.** state-art has no analytics, no accounts and no outbound requests of its own.
- **Viewer scope.** The server binds to `127.0.0.1` unless you pass another `--host`. It serves the viewer, the store, the requested source ranges and the status report.
- **Agent boundary.** When an agent reads a file to describe it, that follows your agent's own model policy, exactly like any other request. The store contains names, descriptions, hashes and line ranges, not the source itself.
- **Verification outputs.** `.state-art/verify/` holds generated TLA+ and Lean files; they contain chart labels and edge ids, not the source text.
- **Secrets.** state-art does not scan for secrets. If a label or summary contains one, it is stored like any other text, so keep secrets out of chart descriptions.

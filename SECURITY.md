# Security

state-art reads files and hashes line ranges. It does not execute project code, load remote content, or send telemetry.

The viewer binds to `127.0.0.1` by default. If you pass another `--host`, anyone who can reach that interface can read the store and the source ranges it references.

Report a vulnerability privately through GitHub's **Security → Report a vulnerability** on this repository. Do not open a public issue for an unfixed vulnerability.

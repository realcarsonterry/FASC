# Security Policy

## Supported Versions

Only the latest `0.1.x` release line on `main` receives security fixes during v1.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities (such as path traversal, symlink escape, command injection, or unintended target-code execution).

Instead, report vulnerabilities privately via GitHub Security Advisories for `https://github.com/realcarsonterry/refact-mcp/security/advisories/new` with:

- A clear description of the issue and affected component (`platform/fs`, `platform/process`, `modules/sandbox`, `adapters/mcp`, `workflows/setup`, etc.);
- Minimal reproduction steps;
- Potential security impact.

We will acknowledge receipt and coordinate a fix before public disclosure.

## Security Model & Non-Claims

Please read [docs/security-and-limitations.md](./docs/security-and-limitations.md) for the exact threat model. In particular:

1. **Read-only commands/tools never execute target repository code or `package.json` scripts.**
2. **Test execution is opt-in only** (`--allow-exec` in CLI, `allowProjectTestExecution: true` in MCP). When explicitly authorized, the target repository's test command executes as a child process under the current OS user's privileges.
3. **Git Worktrees and child processes are not an OS-level security sandbox.** If you run authorized test suites on untrusted repositories, run `refact-mcp` inside a container or VM.

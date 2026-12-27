import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { execGitChecked } from "./gitCommandRunner.js";
import type { GitCliError, GitClient, GitTreeChange, ResolvedGitClientOptions } from "./types.js";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const invalid = (): Result<never, GitCliError> =>
  err({ code: "GIT_COMMAND_FAILED", message: "Cannot read complete Git tree data." });

function parseDelta(text: string): Result<GitTreeChange[], GitCliError> {
  const fields = text.split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) return invalid();
  const changes: GitTreeChange[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const path = fields[i + 1];
    const match = /^:(\d{6}) (\d{6}) ([a-f0-9]+) ([a-f0-9]+) [AMD]$/.exec(fields[i] ?? "");
    if (!path || !match) return invalid();
    const [, beforeMode, afterMode, before, after] = match;
    if (!beforeMode || !afterMode || !before || !after || !OBJECT_ID.test(before) || !OBJECT_ID.test(after)) {
      return invalid();
    }
    changes.push({ path, beforeMode, afterMode, before, after });
  }
  return ok(changes);
}

export function createTreeReader(options: ResolvedGitClientOptions): Pick<
  GitClient, "readStagedDelta" | "readBlobText" | "readCommitIdentity"
> {
  async function run(cwd: string, args: string[], signal?: AbortSignal): Promise<Result<string, GitCliError>> {
    const res = await execGitChecked(cwd, args, options, signal ? { signal } : {});
    if (!res.ok) return res;
    return res.value.stdoutTruncated || res.value.stdout.includes("\uFFFD") ? invalid() : ok(res.value.stdout);
  }
  return {
    async readStagedDelta(cwd, base, signal) {
      if (!OBJECT_ID.test(base)) return invalid();
      const tree = await run(cwd, ["write-tree"], signal);
      if (!tree.ok) return tree;
      const id = tree.value.trim();
      if (!OBJECT_ID.test(id)) return invalid();
      const diff = await run(cwd, [
        "diff-tree", "-r", "--raw", "--no-abbrev", "--no-renames", "--no-commit-id",
        "--no-ext-diff", "--ignore-submodules=none", "-z", base, id, "--",
      ], signal);
      if (!diff.ok) return diff;
      const changes = parseDelta(diff.value);
      return changes.ok ? ok({ tree: id, changes: changes.value }) : changes;
    },
    async readBlobText(cwd, id, signal) {
      if (!OBJECT_ID.test(id)) return invalid();
      return run(cwd, ["cat-file", "blob", id], signal);
    },
    async readCommitIdentity(cwd, id, signal) {
      if (!OBJECT_ID.test(id)) return invalid();
      const facts = await run(cwd, ["show", "-s", "--no-show-signature", "--format=%T %P", id], signal);
      if (!facts.ok) return facts;
      const [tree, parent, extra] = facts.value.trim().split(" ");
      if (!tree || !parent || extra || !OBJECT_ID.test(tree) || !OBJECT_ID.test(parent)) return invalid();
      return ok({ tree, parent });
    },
  };
}

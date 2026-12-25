# `fasc` Runnable Catch-in-the-Act Examples

Three self-contained, zero-extra-dependency demos that run the real `fasc` CLI inside isolated temporary Git repositories (leaving your working tree and host state directory untouched).

## Prerequisites

From the repository root (Node.js `>= 22` and Git required):

```bash
npm ci && npm run build
```

---

## 01 — False-Green Service Test Caught by Loopback Witness Proxy (`01-false-green-service/`)

**Scenario:** A stale server from `main` stays alive on `127.0.0.1` returning HTTP `200 OK`, while a refactor patch breaks the candidate service to return HTTP `500`.

- **Case A:** The smoke test respects `BASE` injected by `fasc`'s loopback witness proxy. `fasc` boots the patched candidate inside the isolated worktree, routes traffic through the proxy, verifies the candidate received the request (`targetBinding: "verified"`), catches HTTP `500` (`TEST_EXIT_NON_ZERO`), and rolls back `main`.
- **Case B (Classic False Green):** A broken smoke test ignores `BASE` and hits the stale `200 OK` server directly — **exiting `0`**. Because `fasc`'s loopback witness proxy observes `0` verified requests against the candidate instance, it refuses the false green (`TEST_TARGET_UNVERIFIED`, `targetBinding: "unverified"`) and rolls back cleanly.

**Copy-and-run command:**

```bash
node examples/01-false-green-service/demo.mjs
```

**Expected output:**

```text
=== Example 01: Catching False-Green Service Tests (stale 200 server on 127.0.0.1:<port>) ===

[Case A] Stale server returns 200 OK, candidate returns 500 (test uses BASE via loopback witness proxy):
  outcome.status      = rolled_back
  project_tests.gate  = failed (TEST_EXIT_NON_ZERO)
  provenance.binding  = verified
  gate.summary        = Project tests failed with exit code 1 in <ms>ms. Verified 1 request(s) hit candidate instance '<id>'.
  main src/index.ts   = export function serviceStatus(): number {   return 200; } (rolled back cleanly)

[Case B] Smoke test IGNORES BASE and hits stale 200 OK server (test exits 0, classic false green!):
  outcome.status      = rolled_back
  project_tests.gate  = failed (TEST_TARGET_UNVERIFIED)
  provenance.binding  = unverified
  gate.summary        = Project tests exited 0 without sending any verified request to the managed candidate service target; exit code 0 alone cannot prove the candidate service was tested.
  main src/index.ts   = export function serviceStatus(): number {   return 200; } (rolled back cleanly)
```

---

## 02 — Silent TypeScript Public API Breaks Caught & Rolled Back (`02-silent-api-break/`)

**Scenario:** Two changes that pass `tsc --noEmit` with **0 errors** inside the package, yet silently break downstream consumers:

- **Case A:** Narrowing an exported class property from `public apiToken` to `private apiToken` in `src/billing.ts`.
- **Case B:** Changing `export * from "./billing.js"` to `export type * from "./billing.js"` in `src/index.ts`, stripping runtime value exports (`BillingClient`, `formatInvoiceId`) while keeping type positions compiling.

`fasc`'s semantic `ts.Type`-graph `PublicApiGate` catches both (`BREAKING_PUBLIC_API_CHANGE`) and rolls back `main`.

**Copy-and-run command:**

```bash
node examples/02-silent-api-break/demo.mjs
```

**Expected output:**

```text
=== Example 02: Catching Silent TypeScript Public API Breaks ===

[Case A] Narrow exported class member `public apiToken` -> `private apiToken`:
  typecheck gate   = passed (tsc sees 0 errors inside the package!)
  public_api gate  = failed (BREAKING_PUBLIC_API_CHANGE)
  changed exports  = [BillingClient]
  outcome.status   = rolled_back
  main billing.ts  = public apiToken preserved

[Case B] Replace `export * from "./billing.js"` -> `export type * from "./billing.js"`:
  typecheck gate   = passed (tsc sees 0 errors!)
  public_api gate  = failed (BREAKING_PUBLIC_API_CHANGE)
  changed exports  = [BillingClient, formatInvoiceId]
  outcome.status   = rolled_back
  main index.ts    = export * from "./billing.js"; (rolled back cleanly)
```

---

## 03 — 3,000-Line God File: Exact 4-Line Surgical Commit vs Full-File Rewrite Rejection (`03-god-file-safe-patch/`)

**Scenario:** `src/godFile.ts` is an exact 3,000-line TypeScript file.

- **Case A (Surgical `edit_hunks`):** Editing 2 distant lines (line 3 and line 2998) is measured by bounded line-level Myers diff as exactly **4 changed lines** (2 removed + 2 added) — well under the default 600-line blast-radius cap — and commits cleanly after passing all gates.
- **Case B (Full same-length `replace_full` rewrite):** Rewriting all 3,000 lines with an equal-length 3,000-line payload measures **6,000 changed lines** and is rejected before touching Git (`BLAST_RADIUS_EXCEEDED`).

**Copy-and-run command:**

```bash
node examples/03-god-file-safe-patch/demo.mjs
```

**Expected output:**

```text
=== Example 03: 3,000-Line God File — Surgical 2-Line Patch vs Full Rewrite ===

[Case A] Surgical `edit_hunks` touching 2 distant lines (line 3 & line 2998) in 3,000-line src/godFile.ts:
  outcome.status    = committed
  totalChangedLines = 4 (exact Myers line diff: 2 removed + 2 added, well under 600-line cap)
  mergedCommitSha   = <40-char git sha>

[Case B] Full same-length `replace_full` rewrite of all 3,000 lines (still 3,000 lines, 6,000 diff lines):
  outcome.status    = blocked
  reason.code       = BLAST_RADIUS_EXCEEDED
  reason.message    = Patch changes 6000 lines, exceeding maxTotalChangedLines limit (600).
```

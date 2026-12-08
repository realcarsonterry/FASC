import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "..");
const TARGET_DIR = path.join(REPO_ROOT, "dist", "platform", "treesitter", "wasm");
const GRAMMAR_FILES = ["tree-sitter-python.wasm", "tree-sitter-go.wasm"];

const require = createRequire(import.meta.url);

fs.mkdirSync(TARGET_DIR, { recursive: true });

for (const fileName of GRAMMAR_FILES) {
  const sourcePath = require.resolve(`@vscode/tree-sitter-wasm/wasm/${fileName}`);
  const targetPath = path.join(TARGET_DIR, fileName);
  fs.copyFileSync(sourcePath, targetPath);
}

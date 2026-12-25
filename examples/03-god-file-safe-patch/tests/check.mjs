import fs from "node:fs";

const text = fs.readFileSync("src/godFile.ts", "utf8").replace(/\r\n/g, "\n");
const lines = text.trimEnd().split("\n");

if (lines.length !== 3000) {
  console.error(`Expected 3000 lines, got ${lines.length}`);
  process.exit(1);
}
if (!text.includes("export function computeHeaderChecksum") || !text.includes("export function computeFooterChecksum")) {
  console.error("Missing expected exported checksum functions.");
  process.exit(1);
}
console.log(`Verified ${lines.length}-line godFile invariants.`);

import fs from "node:fs";
import http from "node:http";

const port = Number(process.env.PORT);
const source = fs.readFileSync("src/index.ts", "utf8");
const match = source.match(/return\s+(\d+)\s*;/);
const statusCode = match ? Number(match[1]) : 200;

const server = http.createServer((req, res) => {
  const headers = {
    "content-type": "application/json",
    "x-fasc-instance-id": process.env.FASC_INSTANCE_ID ?? "",
    "x-fasc-candidate-fingerprint": process.env.FASC_CANDIDATE_FINGERPRINT ?? "",
  };
  if (req.url === "/__fasc_ready") {
    res.writeHead(200, headers);
    res.end(
      JSON.stringify({
        ok: true,
        instanceId: process.env.FASC_INSTANCE_ID ?? null,
        candidateFingerprint: process.env.FASC_CANDIDATE_FINGERPRINT ?? null,
      }),
    );
    return;
  }
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify({ status: statusCode, source: "candidate-worktree" }));
});

server.listen(port, "127.0.0.1");

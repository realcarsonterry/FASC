const base = process.env.BASE || "http://127.0.0.1:18080";
const response = await fetch(`${base}/status`);
const body = await response.json();

if (!response.ok) {
  console.error(`Candidate returned HTTP ${response.status}:`, JSON.stringify(body));
  process.exit(1);
}

console.log(`Health check passed (${response.status}):`, JSON.stringify(body));

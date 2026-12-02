const url = process.argv[2] || process.env.LOCAL_TEST_URL;
const since = Number(process.argv[3] || 0) || 0;
const until = process.argv[4] || 'end';

if (!url) {
  console.error('usage: node wait-output.mjs <url> [since] [end|turn]');
  process.exit(1);
}

try {
  const endpoint = `${url.replace(/\/$/, '')}/api/wait?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`;
  const response = await fetch(endpoint, { headers: { Accept: 'application/json' } });
  const text = await response.text();
  if (!response.ok) {
    console.error(`wait failed: HTTP ${response.status} ${text.slice(0, 300)}`);
    process.exit(1);
  }
  process.stdout.write(text + '\n');
} catch (error) {
  console.error(`wait failed: ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
}

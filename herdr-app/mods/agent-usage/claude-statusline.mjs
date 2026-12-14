// Optional Claude Code statusLine command. Append -- PROGRAM [ARGS ...] to keep
// using an existing statusline that doesn't already write Agent Usage's cache.
// The command is launched directly. On Windows pass an executable (e.g.
// node and a script path) rather than a .cmd or .bat shell launcher.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function save(reading) {
  const dir = join(homedir(), '.claude', 'statusline');
  const file = join(dir, '.usage-cache.json');
  const temp = `${file}.${randomUUID()}`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(temp, JSON.stringify(reading), { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } catch {
    try { unlinkSync(temp); } catch {}
  }
}

const input = readFileSync(0);
const reading = {};
try {
  const limits = JSON.parse(input)?.rate_limits;
  const now = Date.now();
  for (const [key, window, hours] of [['sevenDay', limits?.seven_day, 168], ['fiveHour', limits?.five_hour, 5]]) {
    const pct = window?.used_percentage;
    const reset = window?.resets_at;
    if (!Number.isFinite(pct) || pct < 0 || pct > 100 || !Number.isSafeInteger(reset)) continue;
    if (reset * 1000 <= now || reset * 1000 > now + (hours * 60 + 5) * 60_000) continue;
    reading[key] = Math.round(pct);
    reading[key + 'Resets'] = reset * 1000;
  }
  if (Object.keys(reading).length) save(reading);
} catch {} // No valid reading or no writable cache. Keep the statusline working.

if (process.argv[2] === '--' && process.argv[3]) {
  const result = spawnSync(process.argv[3], process.argv.slice(4), {
    input, stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (result.error) console.error('Unable to run the configured statusline:', result.error.code);
  process.exitCode = result.status ?? 1;
} else if (reading.sevenDay != null) {
  console.log(`week ${reading.sevenDay}%`);
} else if (reading.fiveHour != null) {
  console.log(`5h ${reading.fiveHour}%`);
}

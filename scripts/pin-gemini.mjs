// Both release commands call prepare after updating package.json and its lock. Gemini installs
// the GitHub release source, so its server must launch the npm package from that same release.
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const old = process.argv[2];
const { version } = read('package.json');
const lock = read('package-lock.json');
const file = 'gemini-extension.json';
const text = readFileSync(file, 'utf8');
const ext = JSON.parse(text);
const server = ext.mcpServers?.sawbuck;
if (!version || lock.version !== version || lock.packages?.['']?.version !== version)
  throw new Error('package.json and both root versions in package-lock.json must agree before pinning Gemini.');
if (!old || ext.name !== 'sawbuck' || ext.version !== old || server?.command !== 'npx' ||
    !isDeepStrictEqual(server.args, ['-y', 'sawbuck@' + old, 'mcp']))
  throw new Error('Review gemini-extension.json: expected the Sawbuck extension and its exact npm pin at ' + old);
// the two strings only, so the file keeps its layout; then read back what was written
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const next = text.replace(new RegExp(`("version"\\s*:\\s*")${esc(old)}(")`), `$1${version}$2`).replace(`"sawbuck@${old}"`, `"sawbuck@${version}"`);
const back = JSON.parse(next);
if (back.version !== version || !isDeepStrictEqual(back.mcpServers?.sawbuck?.args, ['-y', 'sawbuck@' + version, 'mcp']))
  throw new Error('Review gemini-extension.json: its version and server pin did not both move to ' + version);
writeFileSync(file, next);

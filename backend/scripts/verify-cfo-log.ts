// ADR-0027: anyone holding an export of GET /v1/orgs/:orgId/ai/cfo/log can replay it.
// Usage: pnpm cfo-log:verify <export.json> [expected-signer-address]
import { readFile } from 'node:fs/promises';
import {
  verifyCfoLog,
  type CfoLogEntryData,
} from '../src/automation/cfo-log.js';

const [file, signer] = process.argv.slice(2);
if (!file) {
  console.error('usage: verify-cfo-log <export.json> [expected-signer]');
  process.exit(2);
}
const exported = JSON.parse(await readFile(file, 'utf8')) as {
  entries: CfoLogEntryData[];
};
const verdict = await verifyCfoLog(exported.entries, signer);
console.log(JSON.stringify(verdict));
process.exit(verdict.ok ? 0 : 1);

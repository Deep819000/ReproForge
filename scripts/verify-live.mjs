#!/usr/bin/env node
/**
 * One-command end-to-end live Fail-to-Pass runner for a Jira ticket.
 * Usage: node scripts/verify-live.mjs MOBL-58
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Load .env locally if REPROFORGE_WEBHOOK_URL is not already exported
const envPath = path.join(ROOT, '.env');
if (!process.env.REPROFORGE_WEBHOOK_URL && fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const k = trimmed.slice(0, eqIdx).trim();
      const v = trimmed.slice(eqIdx + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

const issueKey = (process.argv[2] || 'MOBL-58').toUpperCase();
const { handleJsonRpcMessage } = await import('../mcp-bridge/server.mjs');

console.log(`\n1) Ensuring checkoutService.js starts BUGGY...`);
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'demo-toggle.mjs'), 'buggy'], { stdio: 'inherit' });

console.log(`\n2) Fetching synthesized test from Jira (${issueKey})...`);
const fetchRes = await handleJsonRpcMessage({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'reproforge_fetch_repro', arguments: { issueKey } },
});
const fetchData = JSON.parse(fetchRes.result.content[0].text);
console.log(`   File: ${fetchData.writtenFile}\n   SHA-256: ${fetchData.testSha256}`);

console.log(`\n3) Running local test against BUGGY code -> expecting REPRO_FAIL_RED...`);
const redRes = await handleJsonRpcMessage({
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/call',
  params: { name: 'reproforge_run_local_repro', arguments: { issueKey, autoSyncToJira: true } },
});
const redData = JSON.parse(redRes.result.content[0].text);
console.log(`   Phase: ${redData.phase} | Exit: ${redData.exitCode} | Synced: ${Boolean(redData.syncResult?.ok)}`);

console.log(`\n4) Applying 1-line code fix to checkoutService.js...`);
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'demo-toggle.mjs'), 'fixed'], { stdio: 'inherit' });

console.log(`\n5) Re-running exact same test -> expecting FIX_PASS_GREEN + Unified Diff...`);
const greenRes = await handleJsonRpcMessage({
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: 'reproforge_run_local_repro', arguments: { issueKey, autoSyncToJira: true } },
});
const greenData = JSON.parse(greenRes.result.content[0].text);
console.log(
  `   Phase: ${greenData.phase} | Exit: ${greenData.exitCode} | Identical Test SHA-256: ${
    greenData.testSha256 === redData.testSha256
  } | Diff Captured: ${greenData.gitDiffCaptured} | Synced: ${Boolean(greenData.syncResult?.ok)}`
);

console.log(`\n6) Leaving checkoutService.js in FIXED state (run "node scripts/demo-toggle.mjs buggy" before "npm test").\n`);

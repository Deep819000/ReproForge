import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('Manifest declares required Codegeist 2026 modules cleanly', () => {
  const manifest = fs.readFileSync(path.join(ROOT, 'manifest.yml'), 'utf8');
  assert.match(manifest, /rovo:agent:/);
  assert.match(manifest, /rovo:skill:/);
  assert.match(manifest, /rovo:mcp:/);
  assert.match(manifest, /jira:issuePanel:/);
  assert.match(manifest, /llm:/);
  assert.match(manifest, /webtrigger:/);
  assert.match(manifest, /read:graph:user:atlassian/);
});

test('Rovo skill enforces No Reproduction, No Fix contract', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'repro-engineer', 'SKILL.md'), 'utf8');
  assert.match(skill, /No Reproduction, No Fix/);
  assert.match(skill, /REPRO_FAIL_RED/);
  assert.match(skill, /FIX_PASS_GREEN/);
});

test('MCP JSON-RPC server exposes initialize, tools/list, fetch, and live local reproduction failure', async () => {
  const { handleJsonRpcMessage } = await import('../mcp-bridge/server.mjs');

  const initResp = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(initResp.result.serverInfo.name, 'reproforge-mcp');

  const listResp = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const toolNames = listResp.result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    'reproforge_fetch_repro',
    'reproforge_run_local_repro',
    'reproforge_sync_proof',
  ]);

  const fetchResp = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'reproforge_fetch_repro', arguments: { issueKey: 'SCRUM-1' } },
  });
  const fetchPayload = JSON.parse(fetchResp.result.content[0].text);
  assert.equal(fetchPayload.ok, true);
  assert.equal(fs.existsSync(fetchPayload.writtenFile), true);

  const runResp = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'reproforge_run_local_repro', arguments: { issueKey: 'SCRUM-1', autoSyncToJira: true } },
  });
  const runPayload = JSON.parse(runResp.result.content[0].text);
  // Expect REPRO_FAIL_RED because demo-target-app/src/checkoutService.js intentionally contains the bug!
  assert.equal(runPayload.phase, 'REPRO_FAIL_RED');
  assert.notEqual(runPayload.exitCode, 0);
  assert.match(runPayload.output, /NaN|blank coupon|failed/i);

  // Clean up generated test artifact & local proof log after verification
  fs.rmSync(fetchPayload.writtenFile, { force: true });
  fs.rmSync(path.join(ROOT, '.reproforge-local-proofs.json'), { force: true });
});

test('Demo target app services exhibit exact reproducible bugs for SCRUM-1, SCRUM-2, SCRUM-3', async () => {
  const { applyCouponDiscount } = await import('../demo-target-app/src/checkoutService.js');
  const { calculateCartTotal } = await import('../demo-target-app/src/cartService.js');
  const { parseBearerToken } = await import('../demo-target-app/src/authGuard.js');

  assert.equal(Number.isNaN(applyCouponDiscount(100, '   ')), true);
  assert.equal(calculateCartTotal([{ id: 'sku-1', price: 25, qty: -2 }]), -50);
  assert.throws(() => parseBearerToken({}), TypeError);
});

test('prepareRunnableLocalTest wraps raw LLM Jest-style output into valid executable Node test', async () => {
  const { prepareRunnableLocalTest } = await import('../mcp-bridge/server.mjs');
  const rawLlmSnippet = `describe('applyCouponDiscount', () => {\n  test('blank promo returns 100', () => {\n    expect(applyCouponDiscount(100, '   ')).toBe(100);\n  });\n});`;
  const wrapped = prepareRunnableLocalTest({
    targetFile: 'src/services/checkoutService.js',
    targetSymbol: 'applyCouponDiscount',
    testCode: rawLlmSnippet,
  });
  assert.match(wrapped, /import \{ describe, test \} from 'node:test';/);
  assert.match(wrapped, /import \{ applyCouponDiscount \} from '\.\.\/\.\.\/src\/checkoutService\.js';/);
  assert.match(wrapped, /const expect = /);
});

test('Setup error guard rejects ReferenceError/SyntaxError while accepting AssertionError', async () => {
  const { isSetupOrSyntaxError } = await import('../mcp-bridge/server.mjs');
  assert.equal(isSetupOrSyntaxError('ReferenceError: describe is not defined'), true);
  assert.equal(isSetupOrSyntaxError('SyntaxError: Unexpected token'), true);
  assert.equal(isSetupOrSyntaxError('AssertionError [ERR_ASSERTION]: NaN !== 100'), false);
});

test('MCP run captures SHA-256 test digest, target digest, and unified diff across RED -> GREEN', async () => {
  const { handleJsonRpcMessage } = await import('../mcp-bridge/server.mjs');
  const { execFileSync } = await import('node:child_process');

  const redFetch = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'reproforge_fetch_repro', arguments: { issueKey: 'SCRUM-1' } },
  });
  const redFetchData = JSON.parse(redFetch.result.content[0].text);
  assert.equal(redFetchData.testSha256.length, 64);

  const redRun = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'reproforge_run_local_repro', arguments: { issueKey: 'SCRUM-1', autoSyncToJira: true } },
  });
  const redData = JSON.parse(redRun.result.content[0].text);
  assert.equal(redData.phase, 'REPRO_FAIL_RED');
  assert.equal(redData.testSha256, redFetchData.testSha256);

  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'demo-toggle.mjs'), 'fixed']);
    const greenRun = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'reproforge_run_local_repro', arguments: { issueKey: 'SCRUM-1', autoSyncToJira: true } },
    });
    const greenData = JSON.parse(greenRun.result.content[0].text);
    assert.equal(greenData.phase, 'FIX_PASS_GREEN');
    assert.equal(greenData.testSha256, redData.testSha256);
    assert.equal(greenData.targetSha256.length, 64);
    assert.notEqual(greenData.targetSha256, redData.targetSha256);
    assert.equal(greenData.gitDiffCaptured, true);
    assert.match(greenData.syncResult.gitDiff, /^@@ -\d+,\d+ \+\d+,\d+ @@/m);
    assert.match(greenData.syncResult.gitDiff, /\+  if \(typeof couponCode !== 'string'/);
  } finally {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'demo-toggle.mjs'), 'buggy']);
    fs.rmSync(redFetchData.writtenFile, { force: true });
    fs.rmSync(path.join(ROOT, '.reproforge-meta'), { recursive: true, force: true });
    fs.rmSync(path.join(ROOT, '.reproforge-local-proofs.json'), { force: true });
  }
});

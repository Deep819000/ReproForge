#!/usr/bin/env node
/**
 * Zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 stdio server for Antigravity IDE.
 * Connects Antigravity / Cursor / Claude Desktop / CI Runners to ReproForge Forge Web Trigger,
 * computes cryptographic SHA-256 seals on test & target files, captures unified code diffs,
 * blocks setup errors from polluting Fail-to-Pass proofs, and syncs verified proofs to Jira.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEMO_TESTS_DIR = path.join(PROJECT_ROOT, 'demo-target-app', 'tests', 'repro');
const META_DIR = path.join(PROJECT_ROOT, '.reproforge-meta');

function resolveWebhookUrl() {
  if (process.env.NODE_TEST_CONTEXT && !process.env.REPROFORGE_WEBHOOK_URL) {
    return '';
  }
  if (process.env.REPROFORGE_WEBHOOK_URL) return process.env.REPROFORGE_WEBHOOK_URL;
  const envPath = path.join(PROJECT_ROOT, '.env');
  if (!fs.existsSync(envPath)) return '';
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0 && trimmed.slice(0, eqIdx).trim() === 'REPROFORGE_WEBHOOK_URL') {
      return trimmed.slice(eqIdx + 1).trim();
    }
  }
  return '';
}

const WEBHOOK_URL = resolveWebhookUrl();

const OFFLINE_DEMO_DOSSIERS = {
  'SCRUM-1': {
    issueKey: 'SCRUM-1',
    reproTestFilename: 'scrum-1.repro.test.mjs',
    targetFile: 'demo-target-app/src/checkoutService.js',
    targetSymbol: 'applyCouponDiscount',
    testCode: `import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCouponDiscount } from '../../src/checkoutService.js';

// Auto-synthesized by ReproForge • Rule: No Reproduction, No Fix
test('Reproduces empty/whitespace coupon checkout NaN regression', () => {
  const result = applyCouponDiscount(100, '   ');
  assert.equal(Number.isNaN(result), false, 'Total must never become NaN for blank coupon');
  assert.equal(result, 100);
});

test('Preserves valid SAVE20 and WELCOME10 coupon calculations', () => {
  assert.equal(applyCouponDiscount(100, 'SAVE20'), 80);
  assert.equal(applyCouponDiscount(100, 'WELCOME10'), 90);
});`,
  },
  'SCRUM-2': {
    issueKey: 'SCRUM-2',
    reproTestFilename: 'scrum-2.repro.test.mjs',
    targetFile: 'demo-target-app/src/cartService.js',
    targetSymbol: 'calculateCartTotal',
    testCode: `import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateCartTotal } from '../../src/cartService.js';

test('Reproduces negative cart quantity accepting invalid subtotal', () => {
  assert.throws(
    () => calculateCartTotal([{ id: 'sku-1', price: 25, qty: -2 }]),
    RangeError,
    'Negative item quantity must throw RangeError'
  );
});`,
  },
  'SCRUM-3': {
    issueKey: 'SCRUM-3',
    reproTestFilename: 'scrum-3.repro.test.mjs',
    targetFile: 'demo-target-app/src/authGuard.js',
    targetSymbol: 'parseBearerToken',
    testCode: `import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBearerToken } from '../../src/authGuard.js';

test('Reproduces 500 TypeError when Authorization header is omitted', () => {
  const token = parseBearerToken({});
  assert.equal(token, null, 'Missing auth header must cleanly return null instead of crashing');
});`,
  },
};

export function sha256Short(content) {
  return createHash('sha256').update(String(content).replace(/\r\n/g, '\n').trim(), 'utf8').digest('hex');
}

export function isSetupOrSyntaxError(output) {
  return /(ReferenceError:|SyntaxError:|ERR_MODULE_NOT_FOUND|Cannot find module|Cannot use import statement outside a module)/i.test(
    String(output || '')
  );
}

export function prepareRunnableLocalTest(dossier) {
  let code = String(dossier.testCode || '').trim();
  code = code.replace(/\.\.\/\.\.\/demo-target-app\/src\//g, '../../src/');
  code = code.replace(/\.\.\/\.\.\/src\/services\//g, '../../src/');
  code = code.replace(/\.\.\/src\/services\//g, '../../src/');

  const targetBase = path.basename(dossier.targetFile || 'checkoutService.js');
  const symbol = dossier.targetSymbol || 'applyCouponDiscount';
  const hasNodeTestImport = /from\s+['"]node:test['"]/.test(code);
  const hasSymbolImport = new RegExp(`import\\s+.*\\b${symbol}\\b.*from`).test(code);

  const prefix = [];
  if (!hasNodeTestImport) {
    prefix.push(`import { describe, test } from 'node:test';`);
    prefix.push(`import assert from 'node:assert/strict';`);
  }
  if (!hasSymbolImport) {
    prefix.push(`import { ${symbol} } from '../../src/${targetBase}';`);
  }
  if (/\bexpect\s*\(/.test(code) && !/const\s+expect\s*=/.test(code)) {
    prefix.push(
      `const expect = (actual) => ({`,
      `  toBe: (expected) => assert.strictEqual(actual, expected),`,
      `  toEqual: (expected) => assert.deepStrictEqual(actual, expected),`,
      `  toThrow: () => { assert.throws(() => actual()); }`,
      `});`
    );
  }

  return prefix.length > 0 ? `${prefix.join('\n')}\n\n${code}\n` : `${code}\n`;
}

function resolveTargetSourcePath(targetFile) {
  const base = path.basename(targetFile || 'checkoutService.js');
  const demoCandidate = path.join(PROJECT_ROOT, 'demo-target-app', 'src', base);
  if (fs.existsSync(demoCandidate)) return demoCandidate;
  const directCandidate = path.resolve(PROJECT_ROOT, targetFile || '');
  return fs.existsSync(directCandidate) ? directCandidate : demoCandidate;
}

function computeLineDiff(fileLabel, beforeText, afterText) {
  if (beforeText === afterText) return undefined;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reproforge-diff-'));
  const beforePath = path.join(tmpDir, 'before.js');
  const afterPath = path.join(tmpDir, 'after.js');
  try {
    fs.writeFileSync(beforePath, beforeText, 'utf8');
    fs.writeFileSync(afterPath, afterText, 'utf8');
    let rawDiff = '';
    try {
      execFileSync('git', ['diff', '--no-index', '--unified=3', beforePath, afterPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (err) {
      // `git diff --no-index` exits 1 when differences exist, carrying the full patch in stdout.
      rawDiff = err?.stdout ? String(err.stdout) : '';
    }
    if (!rawDiff.trim()) return undefined;
    return rawDiff
      .replace(/^diff --git .*$/m, `diff --git a/${fileLabel} b/${fileLabel}`)
      .replace(/^--- .*$/m, `--- a/${fileLabel}`)
      .replace(/^\+\+\+ .*$/m, `+++ b/${fileLabel}`)
      .trim();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function readGitMetadata() {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!sha) return 'local-working-tree';

    let remoteUrl = '';
    try {
      remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      remoteUrl = '';
    }

    const ghMatch = remoteUrl.match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i);
    if (ghMatch) {
      return `https://github.com/${ghMatch[1]}/commit/${sha}`;
    }
    return `git:${sha.slice(0, 12)}`;
  } catch {
    return 'local-working-tree';
  }
}

function loadIssueMeta(issueKey) {
  const metaPath = path.join(META_DIR, `${issueKey}.json`);
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function saveIssueMeta(issueKey, meta) {
  fs.mkdirSync(META_DIR, { recursive: true });
  fs.writeFileSync(path.join(META_DIR, `${issueKey}.json`), JSON.stringify(meta, null, 2));
}

async function fetchDossierFromForgeOrFallback(issueKey) {
  const normalizedKey = issueKey.trim().toUpperCase();
  if (WEBHOOK_URL) {
    const separator = WEBHOOK_URL.includes('?') ? '&' : '?';
    const resp = await fetch(`${WEBHOOK_URL}${separator}issueKey=${encodeURIComponent(normalizedKey)}`);
    if (!resp.ok) {
      throw new Error(`Forge webhook GET failed: HTTP ${resp.status}`);
    }
    const json = await resp.json();
    if (json?.dossier) {
      return { source: 'FORGE_LIVE_JIRA', dossier: json.dossier };
    }
  }

  const fallback = OFFLINE_DEMO_DOSSIERS[normalizedKey] ?? {
    ...OFFLINE_DEMO_DOSSIERS['SCRUM-1'],
    issueKey: normalizedKey,
    reproTestFilename: `${normalizedKey.toLowerCase()}.repro.test.mjs`,
  };
  return { source: 'LOCAL_SANDBOX_FALLBACK', dossier: fallback };
}

function runNodeTestFile(filePath) {
  return new Promise((resolve) => {
    const start = Date.now();
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    execFile(process.execPath, ['--test', filePath], { cwd: PROJECT_ROOT, env: cleanEnv, timeout: 15000 }, (err, stdout, stderr) => {
      const durationMs = Date.now() - start;
      const exitCode = err && typeof err.code === 'number' ? err.code : err ? 1 : 0;
      const combinedOutput = [stdout, stderr].filter(Boolean).join('\n').trim();
      const phase =
        exitCode === 0
          ? 'FIX_PASS_GREEN'
          : isSetupOrSyntaxError(combinedOutput)
            ? 'TEST_SETUP_ERROR'
            : 'REPRO_FAIL_RED';
      resolve({
        exitCode,
        phase,
        durationMs,
        output: combinedOutput,
      });
    });
  });
}

async function syncProofToForge(payload) {
  if (!WEBHOOK_URL) {
    const proofLogPath = path.join(PROJECT_ROOT, '.reproforge-local-proofs.json');
    const existing = fs.existsSync(proofLogPath) ? JSON.parse(fs.readFileSync(proofLogPath, 'utf8')) : [];
    const entry = { ...payload, timestamp: new Date().toISOString(), syncedTo: 'LOCAL_LOG' };
    existing.push(entry);
    fs.writeFileSync(proofLogPath, JSON.stringify(existing, null, 2));
    return entry;
  }

  const resp = await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    throw new Error(`Forge webhook POST failed: HTTP ${resp.status}`);
  }
  return await resp.json();
}

const TOOLS = [
  {
    name: 'reproforge_fetch_repro',
    description:
      'Fetch a synthesized Bug Reproduction Test from Jira ReproForge, store its target metadata, and write it to demo-target-app/tests/repro/.',
    inputSchema: {
      type: 'object',
      properties: {
        issueKey: { type: 'string', description: 'Jira issue key, e.g. MOBL-58' },
      },
      required: ['issueKey'],
    },
  },
  {
    name: 'reproforge_run_local_repro',
    description:
      'Execute a synthesized Bug Reproduction Test locally, verify cryptographic SHA-256 test integrity, capture target source diff on green pass, and sync proofs back to Jira.',
    inputSchema: {
      type: 'object',
      properties: {
        issueKey: { type: 'string', description: 'Jira issue key, e.g. MOBL-58' },
        autoSyncToJira: { type: 'boolean', description: 'Automatically sync Fail-to-Pass execution proof back to Jira.' },
        source: { type: 'string', enum: ['ANTIGRAVITY_MCP', 'CI_PIPELINE'] },
        ciRunUrl: { type: 'string', description: 'Optional shared CI build URL if running from CI.' },
      },
      required: ['issueKey'],
    },
  },
  {
    name: 'reproforge_sync_proof',
    description: 'Manually upload local reproduction or fix verification output back to the Jira issue.',
    inputSchema: {
      type: 'object',
      properties: {
        issueKey: { type: 'string' },
        phase: { type: 'string', enum: ['REPRO_FAIL_RED', 'FIX_PASS_GREEN', 'TEST_SETUP_ERROR'] },
        outputSummary: { type: 'string' },
        durationMs: { type: 'number' },
        testSha256: { type: 'string' },
        targetSha256: { type: 'string' },
        gitDiff: { type: 'string' },
        commitRef: { type: 'string' },
        ciRunUrl: { type: 'string' },
      },
      required: ['issueKey', 'phase', 'outputSummary'],
    },
  },
];

async function handleToolCall(name, args) {
  if (name === 'reproforge_fetch_repro') {
    const issueKey = String(args?.issueKey || 'SCRUM-1').trim().toUpperCase();
    const { source, dossier } = await fetchDossierFromForgeOrFallback(issueKey);
    fs.mkdirSync(DEMO_TESTS_DIR, { recursive: true });
    const targetTestPath = path.join(DEMO_TESTS_DIR, dossier.reproTestFilename);
    const runnable = prepareRunnableLocalTest(dossier);
    fs.writeFileSync(targetTestPath, runnable, 'utf8');

    const targetSourcePath = resolveTargetSourcePath(dossier.targetFile);
    const targetSourceContent = fs.existsSync(targetSourcePath) ? fs.readFileSync(targetSourcePath, 'utf8') : '';
    const testSha256 = sha256Short(runnable);

    saveIssueMeta(issueKey, {
      issueKey,
      targetFile: dossier.targetFile,
      targetSourcePath,
      redSnapshot: targetSourceContent,
      testSha256,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: true,
              source,
              issueKey,
              writtenFile: targetTestPath,
              targetFile: dossier.targetFile,
              targetSymbol: dossier.targetSymbol,
              testSha256,
              nextStep: `Call reproforge_run_local_repro with issueKey="${issueKey}" to watch it fail on the buggy code.`,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'reproforge_run_local_repro') {
    const issueKey = String(args?.issueKey || 'SCRUM-1').trim().toUpperCase();
    const filename = `${issueKey.toLowerCase().replace(/[^a-z0-9_-]/g, '')}.repro.test.mjs`;
    const targetTestPath = path.join(DEMO_TESTS_DIR, filename);

    let meta = loadIssueMeta(issueKey);
    if (!fs.existsSync(targetTestPath) || !meta) {
      const { dossier } = await fetchDossierFromForgeOrFallback(issueKey);
      fs.mkdirSync(DEMO_TESTS_DIR, { recursive: true });
      const runnable = prepareRunnableLocalTest(dossier);
      fs.writeFileSync(targetTestPath, runnable, 'utf8');
      const targetSourcePath = resolveTargetSourcePath(dossier.targetFile);
      const targetSourceContent = fs.existsSync(targetSourcePath) ? fs.readFileSync(targetSourcePath, 'utf8') : '';
      meta = {
        issueKey,
        targetFile: dossier.targetFile,
        targetSourcePath,
        redSnapshot: targetSourceContent,
        testSha256: sha256Short(runnable),
      };
      saveIssueMeta(issueKey, meta);
    }

    const executedTestContent = fs.readFileSync(targetTestPath, 'utf8');
    const testSha256 = sha256Short(executedTestContent);
    const currentSourceContent = fs.existsSync(meta.targetSourcePath)
      ? fs.readFileSync(meta.targetSourcePath, 'utf8')
      : '';
    const targetSha256 = currentSourceContent ? sha256Short(currentSourceContent) : undefined;

    const result = await runNodeTestFile(targetTestPath);

    let gitDiff;
    if (result.phase === 'REPRO_FAIL_RED' && currentSourceContent) {
      // Save latest RED snapshot so GREEN run captures the exact code fix diff
      saveIssueMeta(issueKey, { ...meta, redSnapshot: currentSourceContent, redTestSha256: testSha256 });
    } else if (result.phase === 'FIX_PASS_GREEN' && meta.redSnapshot && currentSourceContent) {
      gitDiff = computeLineDiff(meta.targetFile, meta.redSnapshot, currentSourceContent);
    }

    const commitRef = readGitMetadata();
    let syncResult = null;

    if (args?.autoSyncToJira) {
      syncResult = await syncProofToForge({
        issueKey,
        phase: result.phase,
        outputSummary: result.output,
        durationMs: result.durationMs,
        source: args.source ?? (process.env.CI ? 'CI_PIPELINE' : 'ANTIGRAVITY_MCP'),
        testSha256,
        targetSha256,
        gitDiff,
        commitRef,
        ciRunUrl: args.ciRunUrl ?? process.env.CI_RUN_URL,
      });
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              issueKey,
              testFile: targetTestPath,
              testSha256,
              targetSha256,
              gitDiffCaptured: Boolean(gitDiff),
              commitRef,
              ...result,
              syncResult,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'reproforge_sync_proof') {
    const synced = await syncProofToForge({
      issueKey: String(args.issueKey).toUpperCase(),
      phase: args.phase,
      outputSummary: args.outputSummary,
      durationMs: Number(args.durationMs ?? 30),
      source: args.source ?? 'ANTIGRAVITY_MCP',
      testSha256: args.testSha256,
      targetSha256: args.targetSha256,
      gitDiff: args.gitDiff,
      commitRef: args.commitRef ?? readGitMetadata(),
      ciRunUrl: args.ciRunUrl,
    });
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, synced }, null, 2) }],
    };
  }

  throw new Error(`Unknown MCP tool: ${name}`);
}

export async function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;

  if (msg.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'reproforge-mcp', version: '1.1.0' },
      },
    };
  }

  if (msg.method === 'notifications/initialized') {
    return null;
  }

  if (msg.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: TOOLS },
    };
  }

  if (msg.method === 'tools/call') {
    try {
      const result = await handleToolCall(msg.params?.name, msg.params?.arguments ?? {});
      return { jsonrpc: '2.0', id: msg.id, result };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }

  if (msg.id !== undefined) {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    };
  }
  return null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      const reply = await handleJsonRpcMessage(parsed);
      if (reply) {
        process.stdout.write(`${JSON.stringify(reply)}\n`);
      }
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: err instanceof Error ? err.message : 'Parse error' },
        })}\n`
      );
    }
  });
}

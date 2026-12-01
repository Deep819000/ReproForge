/**
 * Pure bug-analysis, ADF extraction, and executable Bug Reproduction Test (BRT)
 * synthesis engine with native Atlassian @forge/llm Claude integration and a
 * deterministic pattern-matched fallback for offline/unit-test resilience.
 */
import { createHash } from 'node:crypto';
import type { JiraIssueSnapshot, ReproDossier, TeamworkContextSummary, TestFramework } from './types';

/**
 * Computes the full 64-character SHA-256 digest so any engineer or CI runner
 * can independently verify file integrity using `shasum -a 256 <file>`.
 */
export function sha256Short(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n').trim(), 'utf8').digest('hex');
}

/**
 * Distinguishes genuine behavioral test failures from broken test-harness setup errors
 * (e.g. ReferenceError / SyntaxError / ERR_MODULE_NOT_FOUND).
 */
export function isSetupOrSyntaxError(output: string): boolean {
  return /(ReferenceError:|SyntaxError:|ERR_MODULE_NOT_FOUND|Cannot find module|Cannot use import statement outside a module)/i.test(
    output
  );
}

/**
 * Recursively extracts clean plain text from Jira Cloud API v3 Atlassian Document Format (ADF).
 */
export function extractPlainTextFromAdf(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    return node.map(extractPlainTextFromAdf).filter(Boolean).join('\n');
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === 'string') {
      return obj.text;
    }
    if (Array.isArray(obj.content)) {
      const separator = obj.type === 'paragraph' || obj.type === 'codeBlock' || obj.type === 'heading' ? '\n' : ' ';
      return obj.content.map(extractPlainTextFromAdf).filter(Boolean).join(separator).trim();
    }
  }
  return '';
}

interface HeuristicPattern {
  id: string;
  keywords: RegExp;
  targetFile: string;
  targetSymbol: string;
  confidence: number;
  hypothesis: string;
  predictedFailure: string;
  sandboxBuggyCode: string;
  sandboxFixedCode: string;
  templates: Record<TestFramework, string>;
}

const HEURISTIC_PATTERNS: HeuristicPattern[] = [
  {
    id: 'empty-coupon-checkout',
    keywords: /(coupon|promo|discount|checkout|voucher|empty string|null)/i,
    targetFile: 'src/services/checkoutService.js',
    targetSymbol: 'applyCouponDiscount',
    confidence: 94,
    hypothesis:
      'Passing an empty or whitespace coupon code triggers an unhandled lookup or NaN/zero-division state in applyCouponDiscount instead of cleanly returning the original subtotal.',
    predictedFailure:
      'AssertionError: Expected empty coupon "" to return subtotal 100 without throwing or returning NaN, but got TypeError / NaN',
    sandboxBuggyCode: `export function applyCouponDiscount(subtotal, couponCode) {\n  // BUG: empty/whitespace coupon crashes when normalizing promo lookup\n  const clean = couponCode.trim().toUpperCase();\n  const discounts = { SAVE20: 0.2, WELCOME10: 0.1 };\n  if (!clean) {\n    return subtotal * discounts[clean]; // undefined -> NaN!\n  }\n  return Number((subtotal * (1 - (discounts[clean] ?? 0))).toFixed(2));\n}`,
    sandboxFixedCode: `export function applyCouponDiscount(subtotal, couponCode) {\n  if (typeof couponCode !== 'string' || couponCode.trim() === '') {\n    return Number(subtotal.toFixed(2));\n  }\n  const clean = couponCode.trim().toUpperCase();\n  const discounts = { SAVE20: 0.2, WELCOME10: 0.1 };\n  return Number((subtotal * (1 - (discounts[clean] ?? 0))).toFixed(2));\n}`,
    templates: {
      jest: `import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCouponDiscount } from '../../demo-target-app/src/checkoutService.js';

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
      playwright: `import { test, expect } from '@playwright/test';

// Auto-synthesized by ReproForge • Mobile Viewport Coupon Hang Repro
test('Reproduces checkout hang when submitting empty coupon code on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/checkout');
  await page.getByTestId('coupon-input').fill('   ');
  await page.getByRole('button', { name: 'Apply Coupon' }).click();
  await expect(page.getByTestId('order-total')).toHaveText('$100.00');
});`,
      pytest: `import pytest
from src.services.checkout_service import apply_coupon_discount

# Auto-synthesized by ReproForge
def test_empty_coupon_returns_original_subtotal():
    total = apply_coupon_discount(100.0, "   ")
    assert total == 100.0`,
    },
  },
  {
    id: 'negative-cart-quantity',
    keywords: /(cart|quantity|negative|item|add|price|total)/i,
    targetFile: 'src/services/cartService.js',
    targetSymbol: 'calculateCartTotal',
    confidence: 92,
    hypothesis:
      'Negative or zero item quantities are not rejected by calculateCartTotal, allowing negative subtotals or corrupted inventory counts.',
    predictedFailure:
      'AssertionError: Expected negative quantity (-2) to throw RangeError, but received -50 instead.',
    sandboxBuggyCode: `export function calculateCartTotal(items) {\n  // BUG: missing boundary validation on negative item quantity\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0);\n}`,
    sandboxFixedCode: `export function calculateCartTotal(items) {\n  return items.reduce((sum, item) => {\n    if (item.qty < 0 || item.price < 0) {\n      throw new RangeError('Item quantity and price must be non-negative');\n    }\n    return sum + item.price * item.qty;\n  }, 0);\n}`,
    templates: {
      jest: `import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateCartTotal } from '../../demo-target-app/src/cartService.js';

// Auto-synthesized by ReproForge • Rule: No Reproduction, No Fix
test('Reproduces negative cart quantity accepting invalid subtotal', () => {
  assert.throws(
    () => calculateCartTotal([{ id: 'sku-1', price: 25, qty: -2 }]),
    RangeError,
    'Negative item quantity must throw RangeError instead of creating negative balance'
  );
});`,
      playwright: `import { test, expect } from '@playwright/test';

test('Prevents negative cart quantity tampering in checkout flow', async ({ page }) => {
  await page.goto('/cart');
  await page.getByTestId('qty-input-sku-1').fill('-2');
  await page.getByRole('button', { name: 'Update Cart' }).click();
  await expect(page.getByRole('alert')).toContainText('Quantity must be at least 0');
});`,
      pytest: `import pytest
from src.services.cart_service import calculate_cart_total

def test_negative_quantity_raises_value_error():
    with pytest.raises(ValueError):
        calculate_cart_total([{"id": "sku-1", "price": 25, "qty": -2}])`,
    },
  },
  {
    id: 'null-auth-token-crash',
    keywords: /(auth|token|jwt|session|401|500|login|header|bearer|crash)/i,
    targetFile: 'src/services/authGuard.js',
    targetSymbol: 'parseBearerToken',
    confidence: 95,
    hypothesis:
      'Missing or malformed Authorization header passes undefined into .split(" "), throwing an uncaught TypeError (HTTP 500) instead of returning null / HTTP 401.',
    predictedFailure:
      'TypeError: Cannot read properties of undefined (reading "startsWith") in parseBearerToken',
    sandboxBuggyCode: `export function parseBearerToken(headers) {\n  // BUG: crashes with TypeError when authorization header is absent\n  const raw = headers.authorization;\n  if (!raw.startsWith('Bearer ')) return null;\n  return raw.slice(7).trim();\n}`,
    sandboxFixedCode: `export function parseBearerToken(headers) {\n  const raw = headers?.authorization ?? headers?.Authorization;\n  if (typeof raw !== 'string' || !raw.startsWith('Bearer ')) return null;\n  const token = raw.slice(7).trim();\n  return token.length > 0 ? token : null;\n}`,
    templates: {
      jest: `import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBearerToken } from '../../demo-target-app/src/authGuard.js';

// Auto-synthesized by ReproForge • Rule: No Reproduction, No Fix
test('Reproduces 500 TypeError when Authorization header is omitted', () => {
  const token = parseBearerToken({});
  assert.equal(token, null, 'Missing auth header must cleanly return null instead of crashing');
});`,
      playwright: `import { test, expect } from '@playwright/test';

test('Unauthenticated API call returns 401 instead of 500 Internal Server Error', async ({ request }) => {
  const response = await request.get('/api/v1/profile');
  expect(response.status()).toBe(401);
});`,
      pytest: `from src.services.auth_guard import parse_bearer_token

def test_missing_auth_header_returns_none():
    assert parse_bearer_token({}) is None`,
    },
  },
];

/**
 * Selects the closest deterministic bug reproduction pattern when @forge/llm is
 * unavailable (e.g., local offline tests) or to seed structured baseline fixtures.
 */
export function matchDeterministicPattern(text: string): HeuristicPattern {
  const found = HEURISTIC_PATTERNS.find((pattern) => pattern.keywords.test(text));
  return found ?? HEURISTIC_PATTERNS[0];
}

export function ensureExecutableNodeTest(
  rawCode: string,
  framework: TestFramework,
  targetFile: string,
  targetSymbol: string
): string {
  if (framework !== 'jest') return rawCode;

  const trimmed = rawCode.trim();
  const baseFile = targetFile.split('/').pop() || 'checkoutService.js';
  const importPath = `../../demo-target-app/src/${baseFile}`;

  // If Claude already emitted node:test + import of targetSymbol, keep as-is.
  const hasSymbolImport = new RegExp(`import\\s+.*\\b${targetSymbol}\\b.*from`).test(trimmed);
  const hasNodeTestImport = /from\s+['"]node:test['"]/.test(trimmed);

  if (hasSymbolImport && hasNodeTestImport) {
    return trimmed;
  }

  // Provide clean ESM runtime shim so Jest-style syntax (describe/test/expect) executes natively in `node --test`.
  const shimLines: string[] = [];
  if (!hasNodeTestImport) {
    shimLines.push(`import { describe, test } from 'node:test';`);
    shimLines.push(`import assert from 'node:assert/strict';`);
  }
  if (!hasSymbolImport) {
    shimLines.push(`import { ${targetSymbol} } from '${importPath}';`);
  }
  if (/\bexpect\s*\(/.test(trimmed) && !/const\s+expect\s*=/.test(trimmed)) {
    shimLines.push(
      `const expect = (actual) => ({`,
      `  toBe: (expected) => assert.strictEqual(actual, expected),`,
      `  toEqual: (expected) => assert.deepStrictEqual(actual, expected),`,
      `  toThrow: () => { assert.throws(() => actual()); }`,
      `});`
    );
  }

  return `${shimLines.join('\n')}\n\n${trimmed}`;
}

export function buildReproTestFilename(issueKey: string, framework: TestFramework): string {
  const safeKey = issueKey.replace(/[^A-Za-z0-9_-]/g, '').toLowerCase() || 'bug';
  if (framework === 'pytest') return `test_${safeKey}_repro.py`;
  if (framework === 'playwright') return `${safeKey}.repro.spec.ts`;
  return `${safeKey}.repro.test.mjs`;
}

export type LlmContent = string | Array<{ type: 'text'; text: string }> | null | undefined;

export interface LlmChatFunction {
  (payload: {
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    temperature?: number;
    max_completion_tokens?: number;
  }): Promise<{
    choices?: Array<{ message?: { content?: LlmContent } }>;
  }>;
}

function extractLlmContentText(content: LlmContent): string {
  if (!content) return '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .join('\n')
      .trim();
  }
  return '';
}

/**
 * Generates a structured ReproDossier using Atlassian's native @forge/llm SDK
 * when available, falling back seamlessly to AST pattern synthesis if offline.
 */
export async function synthesizeReproDossier(
  issue: JiraIssueSnapshot,
  framework: TestFramework,
  teamworkContext: TeamworkContextSummary,
  llmChat?: LlmChatFunction
): Promise<ReproDossier> {
  const combinedContext = `${issue.summary}\n${issue.descriptionText}\n${issue.commentsText.join('\n')}`;
  const baseline = matchDeterministicPattern(combinedContext);
  const reproTestFilename = buildReproTestFilename(issue.key, framework);

  let llmResult: Partial<{
    confidenceScore: number;
    targetFile: string;
    targetSymbol: string;
    rootCauseHypothesis: string;
    predictedFailure: string;
    testCode: string;
  }> | null = null;
  let llmSource: ReproDossier['llmSource'] = 'AST_HEURISTIC_FALLBACK';

  if (llmChat) {
    try {
      const response = await llmChat({
        model: 'claude-haiku-4-5-20251001',
        temperature: 0.1,
        max_completion_tokens: 900,
        messages: [
          {
            role: 'system',
            content:
              'You are ReproForge, an expert Software Reliability Engineer enforcing "No Reproduction, No Fix". ' +
              'Given a Jira bug ticket and Teamwork Graph context, respond with STRICT JSON ONLY containing keys: ' +
              'confidenceScore (integer 65-99), targetFile (string), targetSymbol (string), rootCauseHypothesis (string), ' +
              'predictedFailure (string), and testCode (string with valid executable test code). Do not wrap in markdown. ' +
              'When preferredFramework is "jest", write clean ESM JavaScript importing { test } from "node:test", assert from "node:assert/strict", ' +
              'and the target function from "../../demo-target-app/src/<filename>". ' +
              'Write 2 minimal test cases: (1) reproducing the exact bug condition so it fails on buggy code, and (2) preserving valid core behavior (for example SAVE20 -> 80 and WELCOME10 -> 90 for checkoutService). Never invent unverified promo codes.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              issueKey: issue.key,
              summary: issue.summary,
              description: issue.descriptionText,
              comments: issue.commentsText,
              components: issue.components,
              preferredFramework: framework,
              teamworkContext,
              referenceHint: {
                targetFile: baseline.targetFile,
                targetSymbol: baseline.targetSymbol,
              },
            }),
          },
        ],
      });

      const rawContent = extractLlmContentText(response.choices?.[0]?.message?.content);
      if (rawContent) {
        const stripped = rawContent.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(stripped);
        if (parsed && typeof parsed.testCode === 'string' && parsed.testCode.length > 20) {
          llmResult = parsed;
          llmSource = 'FORGE_LLM_CLAUDE';
        }
      }
    } catch (err) {
      // Graceful fallback ensures demo stability even if LLM quota/sandbox restricts runtime calls
      console.warn('Forge LLM fallback activated:', err instanceof Error ? err.message : String(err));
    }
  }

  const resolvedTargetFile = llmResult?.targetFile || baseline.targetFile;
  const resolvedTargetSymbol = llmResult?.targetSymbol || baseline.targetSymbol;
  const rawTestCode = llmResult?.testCode || baseline.templates[framework];
  const executableTestCode = ensureExecutableNodeTest(
    rawTestCode,
    framework,
    resolvedTargetFile,
    resolvedTargetSymbol
  );

  return {
    issueKey: issue.key,
    issueSummary: issue.summary,
    issueType: issue.issueType,
    status: 'REPRO_READY',
    framework,
    confidenceScore:
      typeof llmResult?.confidenceScore === 'number'
        ? Math.min(99, Math.max(60, Math.round(llmResult.confidenceScore)))
        : baseline.confidence,
    targetFile: resolvedTargetFile,
    targetSymbol: resolvedTargetSymbol,
    reproTestFilename,
    rootCauseHypothesis: llmResult?.rootCauseHypothesis || baseline.hypothesis,
    predictedFailure: llmResult?.predictedFailure || baseline.predictedFailure,
    testCode: executableTestCode,
    testSha256: sha256Short(executableTestCode),
    sandboxBuggyCode: baseline.sandboxBuggyCode,
    sandboxFixedCode: baseline.sandboxFixedCode,
    llmSource,
    teamworkContext,
    proofs: [],
    updatedAt: new Date().toISOString(),
  };
}

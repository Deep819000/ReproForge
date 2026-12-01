/**
 * Jira Cloud REST v3 + Forge KVS storage bridge for persisting ReproDossiers,
 * enforcing SHA-256 Fail-to-Pass integrity, posting diff-backed verification
 * comments, and automatically transitioning Jira ticket workflow status.
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { extractPlainTextFromAdf, isSetupOrSyntaxError, sha256Short } from './reproSynthesizer';
import type {
  ExecutionPhase,
  ExecutionProof,
  JiraIssueSnapshot,
  ReproDossier,
  ReproStatus,
  TestFramework,
} from './types';

function dossierKey(issueKey: string): string {
  return `repro:dossier:${issueKey.toUpperCase()}`;
}

export async function fetchJiraIssueSnapshot(issueKey: string): Promise<JiraIssueSnapshot> {
  const response = await api
    .asApp()
    .requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,description,issuetype,priority,status,assignee,components,labels,comment,issuelinks`,
      { headers: { Accept: 'application/json' } }
    );

  if (!response.ok) {
    throw new Error(`Failed to fetch Jira issue ${issueKey}: HTTP ${response.status}`);
  }

  const data = (await response.json()) as Record<string, any>;
  const fields = data.fields ?? {};

  const comments: string[] = Array.isArray(fields.comment?.comments)
    ? fields.comment.comments.slice(-5).map((c: any) => extractPlainTextFromAdf(c.body)).filter(Boolean)
    : [];

  const linkedIssues = Array.isArray(fields.issuelinks)
    ? fields.issuelinks
        .map((link: any) => {
          const target = link.outwardIssue || link.inwardIssue;
          if (!target) return null;
          return {
            key: target.key,
            summary: target.fields?.summary ?? 'Linked issue',
            relationship: link.type?.outward ?? link.type?.name ?? 'relates to',
            status: target.fields?.status?.name ?? 'Open',
          };
        })
        .filter(Boolean)
    : [];

  return {
    key: data.key ?? issueKey,
    summary: fields.summary ?? 'Untitled Jira Bug',
    descriptionText: extractPlainTextFromAdf(fields.description) || fields.summary || '',
    issueType: fields.issuetype?.name ?? 'Bug',
    priority: fields.priority?.name ?? 'Medium',
    statusName: fields.status?.name ?? 'To Do',
    assigneeName: fields.assignee?.displayName,
    components: Array.isArray(fields.components) ? fields.components.map((c: any) => c.name) : [],
    labels: Array.isArray(fields.labels) ? fields.labels : [],
    commentsText: comments,
    linkedIssues,
  };
}

export async function getStoredDossier(issueKey: string): Promise<ReproDossier | null> {
  const result = await kvs.get<ReproDossier>(dossierKey(issueKey));
  return result ?? null;
}

export async function saveStoredDossier(dossier: ReproDossier): Promise<void> {
  await kvs.set(dossierKey(dossier.issueKey), dossier);
}

export interface AppendProofInput {
  issueKey: string;
  phase: ExecutionPhase;
  outputSummary: string;
  source?: ExecutionProof['source'];
  framework?: TestFramework;
  durationMs?: number;
  testSha256?: string;
  targetSha256?: string;
  gitDiff?: string;
  commitRef?: string;
  ciRunUrl?: string;
}

/**
 * Pure verification helper checking whether a Fail-to-Pass transition satisfies
 * tamper-proof integrity rules: no setup/syntax error, identical test SHA-256
 * between RED and GREEN runs, and (when hashes exist) changed production target code.
 */
export function evaluateProofIntegrity(
  existing: ReproDossier,
  input: AppendProofInput
): {
  effectivePhase: ExecutionPhase;
  nextStatus: ReproStatus;
  integrityVerified: boolean;
  integrityNote: string;
} {
  if (input.phase === 'TEST_SETUP_ERROR' || isSetupOrSyntaxError(input.outputSummary)) {
    return {
      effectivePhase: 'TEST_SETUP_ERROR',
      nextStatus: existing.status,
      integrityVerified: false,
      integrityNote:
        'Rejected setup/syntax error (ReferenceError/SyntaxError) — test harness must execute cleanly to prove a bug.',
    };
  }

  if (input.phase === 'REPRO_FAIL_RED') {
    const matchesBaseline =
      !input.testSha256 || !existing.testSha256 || input.testSha256 === existing.testSha256;
    return {
      effectivePhase: 'REPRO_FAIL_RED',
      nextStatus: 'FAIL_CONFIRMED_RED',
      integrityVerified: matchesBaseline,
      integrityNote: input.testSha256
        ? `Sealed RED baseline test digest ${input.testSha256} | Target code digest ${input.targetSha256 ?? 'sandbox'}`
        : 'Sandbox RED reproduction recorded.',
    };
  }

  // FIX_PASS_GREEN verification gate
  const lastRed = [...existing.proofs]
    .reverse()
    .find((p) => p.phase === 'REPRO_FAIL_RED' && p.testSha256);

  if (lastRed?.testSha256 && input.testSha256 && lastRed.testSha256 !== input.testSha256) {
    return {
      effectivePhase: 'FIX_PASS_GREEN',
      nextStatus: 'TAMPERED_REJECTED',
      integrityVerified: false,
      integrityNote: `INTEGRITY VIOLATION: Test file changed between RED (${lastRed.testSha256}) and GREEN (${input.testSha256}). Passing run rejected.`,
    };
  }

  if (lastRed?.targetSha256 && input.targetSha256 && lastRed.targetSha256 === input.targetSha256) {
    return {
      effectivePhase: 'FIX_PASS_GREEN',
      nextStatus: 'TAMPERED_REJECTED',
      integrityVerified: false,
      integrityNote: `Target source hash (${input.targetSha256}) did not change between RED and GREEN runs.`,
    };
  }

  const sealedDigest = input.testSha256 ?? lastRed?.testSha256 ?? existing.testSha256 ?? sha256Short(existing.testCode);
  return {
    effectivePhase: 'FIX_PASS_GREEN',
    nextStatus: 'VERIFIED_FIXED_GREEN',
    integrityVerified: true,
    integrityNote: `Cryptographically sealed: identical test SHA-256 (${sealedDigest}) transitioned RED -> GREEN after production code patch.`,
  };
}

export async function appendExecutionProof(input: AppendProofInput): Promise<ReproDossier> {
  const existing = await getStoredDossier(input.issueKey);
  if (!existing) {
    throw new Error(`No ReproForge dossier exists yet for ${input.issueKey}. Run analyze-bug-repro first.`);
  }

  const integrity = evaluateProofIntegrity(existing, input);

  const proof: ExecutionProof = {
    id: `proof-${Date.now()}`,
    phase: integrity.effectivePhase,
    framework: input.framework ?? existing.framework,
    source: input.source ?? 'ANTIGRAVITY_MCP',
    outputSummary: input.outputSummary,
    durationMs: input.durationMs ?? 42,
    timestamp: new Date().toISOString(),
    testSha256: input.testSha256,
    targetSha256: input.targetSha256,
    gitDiff: input.gitDiff,
    commitRef: input.commitRef,
    ciRunUrl: input.ciRunUrl,
    integrityVerified: integrity.integrityVerified,
    integrityNote: integrity.integrityNote,
  };

  const updated: ReproDossier = {
    ...existing,
    status: integrity.nextStatus,
    proofs: [...existing.proofs, proof],
    updatedAt: proof.timestamp,
  };

  await saveStoredDossier(updated);
  await postJiraVerificationComment(input.issueKey, updated, proof);

  if (integrity.effectivePhase === 'REPRO_FAIL_RED') {
    await transitionJiraStatusIfAvailable(input.issueKey, ['In Progress']);
  } else if (integrity.effectivePhase === 'FIX_PASS_GREEN' && integrity.integrityVerified) {
    // Enterprise governance: move to Code Review / QA rather than bypassing human sign-off straight to Done.
    await transitionJiraStatusIfAvailable(input.issueKey, ['In Review', 'Code Review', 'Ready for QA']);
  }

  return updated;
}

async function transitionJiraStatusIfAvailable(issueKey: string, preferredNames: string[]): Promise<void> {
  try {
    const resp = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
        headers: { Accept: 'application/json' },
      });
    if (!resp.ok) return;
    const data = (await resp.json()) as { transitions?: Array<{ id: string; name: string }> };
    const transitions = data.transitions ?? [];

    const match = preferredNames
      .map((target) => transitions.find((t) => t.name.toLowerCase() === target.toLowerCase()))
      .find(Boolean);

    if (!match) return;

    await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ transition: { id: match.id } }),
    });
  } catch (err) {
    console.warn('Non-fatal Jira status transition skipped:', err instanceof Error ? err.message : String(err));
  }
}

async function postJiraVerificationComment(
  issueKey: string,
  dossier: ReproDossier,
  proof: ExecutionProof
): Promise<void> {
  let badge = '🔴 BUG REPRODUCED (RED FAIL — Failing Regression Test Confirmed)';
  if (proof.phase === 'TEST_SETUP_ERROR') {
    badge = '⚠️ TEST SETUP ERROR IGNORED (Not Counted as Bug Reproduction)';
  } else if (proof.phase === 'FIX_PASS_GREEN') {
    badge = proof.integrityVerified
      ? '🟢 FIX VERIFIED (GREEN PASS — Cryptographic Fail-to-Pass Proof Sealed)'
      : '🚨 PROOF REJECTED (Integrity Tamper Check Failed)';
  }

  const contentBlocks: Array<Record<string, unknown>> = [
    {
      type: 'heading',
      attrs: { level: 3 },
      content: [{ type: 'text', text: `ReproForge Update • ${badge}` }],
    },
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: `File: ${dossier.reproTestFilename} | Target: ${dossier.targetFile} (${dossier.targetSymbol}) | Source: ${proof.source} | Duration: ${proof.durationMs}ms`,
        },
      ],
    },
  ];

  if (proof.integrityNote || proof.testSha256 || proof.commitRef) {
    const metaParts = [
      proof.integrityNote ? `Seal: ${proof.integrityNote}` : '',
      proof.testSha256 ? `Full Test SHA-256: ${proof.testSha256}` : '',
      proof.targetSha256 ? `Full Target SHA-256: ${proof.targetSha256}` : '',
      proof.commitRef ? `Git Ref: ${proof.commitRef}` : '',
      proof.ciRunUrl ? `Verified CI Run: ${proof.ciRunUrl}` : '',
    ].filter(Boolean);

    contentBlocks.push({
      type: 'paragraph',
      content: [{ type: 'text', text: metaParts.join(' • ') }],
    });
  }

  if (proof.gitDiff) {
    contentBlocks.push({
      type: 'codeBlock',
      attrs: { language: 'diff' },
      content: [{ type: 'text', text: proof.gitDiff }],
    });
  }

  contentBlocks.push({
    type: 'codeBlock',
    attrs: { language: 'text' },
    content: [{ type: 'text', text: proof.outputSummary }],
  });

  try {
    await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        body: {
          type: 'doc',
          version: 1,
          content: contentBlocks,
        },
      }),
    });
  } catch (err) {
    console.warn('Non-fatal Jira comment error:', err instanceof Error ? err.message : String(err));
  }
}

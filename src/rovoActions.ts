/**
 * Rovo Agent & Atlassian MCP (`rovo:mcp`) backend action handlers.
 * Every action strictly validates parameters and enforces "No Reproduction, No Fix".
 */
import { chat } from '@forge/llm';
import {
  appendExecutionProof,
  fetchJiraIssueSnapshot,
  getStoredDossier,
  saveStoredDossier,
} from './services/jiraBridge';
import { synthesizeReproDossier } from './services/reproSynthesizer';
import { gatherTeamworkContext } from './services/teamworkGraph';
import type { ExecutionPhase, TestFramework } from './services/types';

export async function getIssueContextAction(payload: { issueKey?: string }) {
  const issueKey = payload?.issueKey?.trim();
  if (!issueKey) {
    return { error: 'issueKey is required (e.g., SCRUM-1)' };
  }

  const [issue, existingDossier] = await Promise.all([
    fetchJiraIssueSnapshot(issueKey),
    getStoredDossier(issueKey),
  ]);
  const teamworkContext = await gatherTeamworkContext(issue);

  return {
    issue,
    teamworkContext,
    existingDossier,
  };
}

export async function analyzeBugAction(payload: {
  issueKey?: string;
  framework?: TestFramework;
}) {
  const issueKey = payload?.issueKey?.trim();
  if (!issueKey) {
    return { error: 'issueKey is required (e.g., SCRUM-1)' };
  }
  const framework: TestFramework = payload.framework ?? 'jest';

  const issue = await fetchJiraIssueSnapshot(issueKey);
  const teamworkContext = await gatherTeamworkContext(issue);
  const dossier = await synthesizeReproDossier(issue, framework, teamworkContext, chat);

  await saveStoredDossier(dossier);

  return {
    message: `Synthesized executable ${framework} reproduction test (${dossier.reproTestFilename}) with ${dossier.confidenceScore}% confidence.`,
    dossier,
  };
}

export async function getReproStatusAction(payload: { issueKey?: string }) {
  const issueKey = payload?.issueKey?.trim();
  if (!issueKey) {
    return { error: 'issueKey is required' };
  }

  const dossier = await getStoredDossier(issueKey);
  if (!dossier) {
    return {
      issueKey,
      status: 'UNANALYZED',
      message: `No reproduction test generated yet for ${issueKey}. Call analyze-bug-repro first.`,
    };
  }
  return dossier;
}

export async function recordReproResultAction(payload: {
  issueKey?: string;
  phase?: ExecutionPhase;
  outputSummary?: string;
}) {
  const issueKey = payload?.issueKey?.trim();
  const phase = payload?.phase;
  const outputSummary = payload?.outputSummary?.trim();

  if (!issueKey || !phase || !outputSummary) {
    return {
      error: 'issueKey, phase (REPRO_FAIL_RED or FIX_PASS_GREEN), and outputSummary are all required.',
    };
  }

  const updated = await appendExecutionProof({
    issueKey,
    phase,
    outputSummary,
    source: 'ROVO_AGENT',
  });
  return {
    message: `Recorded ${phase} proof on ${issueKey}. Current status: ${updated.status}`,
    dossier: updated,
  };
}

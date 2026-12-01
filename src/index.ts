/**
 * Forge Custom UI resolver & HTTP Web Trigger endpoints for ReproForge.
 * Exposes Jira Issue Panel actions and remote IDE/Antigravity MCP sync.
 */
import Resolver from '@forge/resolver';
import { chat } from '@forge/llm';
import {
  appendExecutionProof,
  fetchJiraIssueSnapshot,
  getStoredDossier,
  saveStoredDossier,
} from './services/jiraBridge';
import { buildReproTestFilename, synthesizeReproDossier } from './services/reproSynthesizer';
import { gatherTeamworkContext } from './services/teamworkGraph';
import type { ExecutionPhase, ReproDossier, TestFramework } from './services/types';

const resolver = new Resolver();

function resolveIssueKeyFromContext(req: { context?: any; payload?: any }): string {
  return (
    req.payload?.issueKey ||
    req.context?.extension?.issue?.key ||
    req.context?.issueKey ||
    'DEMO-101'
  );
}

resolver.define('getReproDashboard', async (req) => {
  const issueKey = resolveIssueKeyFromContext(req);
  const [issue, stored] = await Promise.all([
    fetchJiraIssueSnapshot(issueKey),
    getStoredDossier(issueKey),
  ]);
  const teamworkContext = stored?.teamworkContext ?? (await gatherTeamworkContext(issue));

  return {
    issue,
    dossier: stored,
    teamworkContext,
  };
});

resolver.define('analyzeBug', async (req) => {
  const issueKey = resolveIssueKeyFromContext(req);
  const framework: TestFramework = req.payload?.framework || 'jest';

  const issue = await fetchJiraIssueSnapshot(issueKey);
  const teamworkContext = await gatherTeamworkContext(issue);
  const dossier = await synthesizeReproDossier(issue, framework, teamworkContext, chat);

  await saveStoredDossier(dossier);
  return { issue, dossier };
});

resolver.define('switchFramework', async (req) => {
  const issueKey = resolveIssueKeyFromContext(req);
  const framework: TestFramework = req.payload?.framework || 'jest';

  const existing = await getStoredDossier(issueKey);
  const issue = await fetchJiraIssueSnapshot(issueKey);
  const teamworkContext = existing?.teamworkContext ?? (await gatherTeamworkContext(issue));
  const regenerated = await synthesizeReproDossier(issue, framework, teamworkContext, chat);
  if (existing) {
    regenerated.proofs = existing.proofs;
    regenerated.reproTestFilename = buildReproTestFilename(issueKey, framework);
  }
  await saveStoredDossier(regenerated);
  return { issue, dossier: regenerated };
});

resolver.define('recordExecutionProof', async (req) => {
  const issueKey = resolveIssueKeyFromContext(req);
  const phase: ExecutionPhase = req.payload?.phase || 'REPRO_FAIL_RED';
  const outputSummary: string =
    req.payload?.outputSummary || 'FAIL: Bug reproduced cleanly with AssertionError.';
  const source = req.payload?.source || 'JIRA_SANDBOX';
  const durationMs = Number(req.payload?.durationMs ?? 38);

  const dossier: ReproDossier = await appendExecutionProof({
    issueKey,
    phase,
    outputSummary,
    source,
    framework: req.payload?.framework,
    durationMs,
    testSha256: req.payload?.testSha256,
    targetSha256: req.payload?.targetSha256,
    gitDiff: req.payload?.gitDiff,
    commitRef: req.payload?.commitRef,
    ciRunUrl: req.payload?.ciRunUrl,
  });
  return { dossier };
});

export const handler = resolver.getDefinitions();

/**
 * Web Trigger enabling Antigravity's local MCP server to fetch generated
 * Bug Reproduction Tests (`GET ?issueKey=SCRUM-1`) and upload live execution
 * proofs (`POST { issueKey, phase, outputSummary, durationMs }`) back to Jira.
 */
export async function webhookSync(request: {
  method: string;
  queryParameters?: Record<string, string[]>;
  body?: string;
}) {
  try {
    if (request.method === 'GET') {
      const issueKey = request.queryParameters?.issueKey?.[0];
      if (!issueKey) {
        return {
          statusCode: 400,
          headers: { 'Content-Type': ['application/json'] },
          body: JSON.stringify({ error: 'Missing required query parameter: issueKey' }),
        };
      }

      let dossier = await getStoredDossier(issueKey);
      if (!dossier) {
        const issue = await fetchJiraIssueSnapshot(issueKey);
        const teamworkContext = await gatherTeamworkContext(issue);
        dossier = await synthesizeReproDossier(issue, 'jest', teamworkContext, chat);
        await saveStoredDossier(dossier);
      }

      return {
        statusCode: 200,
        headers: { 'Content-Type': ['application/json'] },
        body: JSON.stringify({ ok: true, dossier }),
      };
    }

    if (request.method === 'POST') {
      const payload = request.body ? JSON.parse(request.body) : {};
      const {
        issueKey,
        phase,
        outputSummary,
        durationMs,
        framework,
        source,
        testSha256,
        targetSha256,
        gitDiff,
        commitRef,
        ciRunUrl,
      } = payload;
      if (!issueKey || !phase || !outputSummary) {
        return {
          statusCode: 400,
          headers: { 'Content-Type': ['application/json'] },
          body: JSON.stringify({
            error: 'POST body requires issueKey, phase (REPRO_FAIL_RED | FIX_PASS_GREEN), and outputSummary',
          }),
        };
      }

      const updated = await appendExecutionProof({
        issueKey,
        phase,
        outputSummary,
        source: source ?? 'ANTIGRAVITY_MCP',
        framework,
        durationMs: Number(durationMs ?? 45),
        testSha256,
        targetSha256,
        gitDiff,
        commitRef,
        ciRunUrl,
      });

      return {
        statusCode: 200,
        headers: { 'Content-Type': ['application/json'] },
        body: JSON.stringify({ ok: true, dossier: updated }),
      };
    }

    return {
      statusCode: 405,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ error: `Method ${request.method} not allowed` }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({
        error: err instanceof Error ? err.message : 'Unexpected webhookSync error',
      }),
    };
  }
}

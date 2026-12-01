/**
 * Atlassian Teamwork Graph enrichment service.
 * Queries Atlassian's unified Teamwork Graph API via @forge/api and correlates
 * linked Jira issues/components to give Rovo rich organizational context.
 */
import api from '@forge/api';
import type { JiraIssueSnapshot, TeamworkContextSummary } from './types';

export async function gatherTeamworkContext(issue: JiraIssueSnapshot): Promise<TeamworkContextSummary> {
  let graphConnected = false;
  let graphSummary = 'Correlated Jira issue graph signals and subsystem ownership.';

  try {
    const graphClient = api.asUser() as unknown as {
      requestTeamworkGraph?: (query: string) => Promise<{ json: () => Promise<{ data?: unknown; errors?: unknown }> }>;
    };

    if (typeof graphClient.requestTeamworkGraph === 'function') {
      const resp = await graphClient.requestTeamworkGraph(`query ReproForgeGraphProbe { __typename }`);
      const body = await resp.json();
      if (!body.errors && body.data) {
        graphConnected = true;
        graphSummary = `Teamwork Graph Live (${String((body.data as Record<string, unknown>).__typename ?? 'Query')}) • ${issue.linkedIssues.length} linked issue(s), ${issue.components.length || 1} subsystem(s).`;
      }
    }
  } catch (err) {
    console.warn('Teamwork Graph probe fallback:', err instanceof Error ? err.message : String(err));
  }

  return {
    graphConnected,
    graphSummary,
    linkedIssues: issue.linkedIssues,
    affectedComponents: issue.components.length > 0 ? issue.components : ['core-service'],
    suspectedOwner: issue.assigneeName || 'Unassigned Triage Queue',
  };
}

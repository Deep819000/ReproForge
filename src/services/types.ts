/**
 * Shared TypeScript types for ReproForge across Forge resolvers, Rovo actions,
 * Atlassian MCP tools, cryptographic Fail-to-Pass sealing, and Teamwork Graph enrichment.
 */

export type TestFramework = 'jest' | 'playwright' | 'pytest';

export type ReproStatus =
  | 'UNANALYZED'
  | 'REPRO_READY'
  | 'FAIL_CONFIRMED_RED'
  | 'VERIFIED_FIXED_GREEN'
  | 'TAMPERED_REJECTED';

export type ExecutionPhase = 'REPRO_FAIL_RED' | 'FIX_PASS_GREEN' | 'TEST_SETUP_ERROR';

export interface TeamworkContextSummary {
  graphConnected: boolean;
  graphSummary: string;
  linkedIssues: Array<{
    key: string;
    summary: string;
    relationship: string;
    status: string;
  }>;
  affectedComponents: string[];
  suspectedOwner?: string;
}

export interface ExecutionProof {
  id: string;
  phase: ExecutionPhase;
  framework: TestFramework;
  source: 'ANTIGRAVITY_MCP' | 'ROVO_AGENT' | 'JIRA_SANDBOX' | 'CI_PIPELINE';
  outputSummary: string;
  durationMs: number;
  timestamp: string;
  testSha256?: string;
  targetSha256?: string;
  gitDiff?: string;
  commitRef?: string;
  ciRunUrl?: string;
  integrityVerified?: boolean;
  integrityNote?: string;
}

export interface ReproDossier {
  issueKey: string;
  issueSummary: string;
  issueType: string;
  status: ReproStatus;
  framework: TestFramework;
  confidenceScore: number;
  targetFile: string;
  targetSymbol: string;
  reproTestFilename: string;
  rootCauseHypothesis: string;
  predictedFailure: string;
  testCode: string;
  testSha256: string;
  sandboxBuggyCode?: string;
  sandboxFixedCode?: string;
  llmSource: 'FORGE_LLM_CLAUDE' | 'AST_HEURISTIC_FALLBACK';
  teamworkContext: TeamworkContextSummary;
  proofs: ExecutionProof[];
  updatedAt: string;
}

export interface JiraIssueSnapshot {
  key: string;
  summary: string;
  descriptionText: string;
  issueType: string;
  priority: string;
  statusName: string;
  assigneeName?: string;
  components: string[];
  labels: string[];
  commentsText: string[];
  linkedIssues: Array<{
    key: string;
    summary: string;
    relationship: string;
    status: string;
  }>;
}

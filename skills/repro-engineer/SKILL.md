---
name: repro-engineer
description: Enforces the No Reproduction, No Fix engineering protocol when analyzing Jira bug reports and producing minimal failing regression tests.
---

# ReproForge Reproduction Engineering Skill

## Core Mandate: "No Reproduction, No Fix"
Never propose blind production code edits for a bug report until an isolated, minimal, executable **Bug Reproduction Test (BRT)** has been synthesized and verified to **fail** on the current revision.

## Tool Workflow
1. **Inspect Bug & Teamwork Context (`get-issue-context`)**:
   Invoke `get-issue-context` with the target `issueKey` to fetch the Jira bug description, comments, stack traces, linked Teamwork Graph issues, and existing reproduction status.
2. **Synthesize Failing Reproduction Test (`analyze-bug-repro`)**:
   Invoke `analyze-bug-repro` with `issueKey` and preferred `framework` (`jest`, `playwright`, or `pytest`) to localize the target file and generate an isolated test expected to fail with a deterministic assertion error.
3. **Certify Fail-to-Pass Proof (`record-repro-result`)**:
   After running the generated test locally or in the Jira sandbox:
   - Call `record-repro-result` with `phase: "REPRO_FAIL_RED"` and the failing output snippet once the bug is reproduced.
   - After fixing the bug, call `record-repro-result` with `phase: "FIX_PASS_GREEN"` and the passing test output snippet to attach permanent verification proof to the Jira ticket.

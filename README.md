# 🛠️ ReproForge — Autonomous Bug-to-Executable Test Agent

**Atlassian Codegeist 2026** • *"No Reproduction, No Fix"*

ReproForge converts vague Jira bug tickets into minimal, isolated, executable **Bug Reproduction Tests (BRTs)** across Jest, Playwright, and PyTest—bridging **Jira Cloud**, **Teamwork Graph**, **Atlassian Rovo**, **Forge `@forge/llm`**, and your local **Antigravity / Cursor / Claude IDE via MCP**.

---

## 🏗️ Architecture

1. **Atlassian Forge Issue Panel (`jira:issuePanel`)**: React + Tailwind Custom UI embedded directly inside Jira issues with a live Fail-to-Pass sandbox and execution proof audit log.
2. **Rovo Agent & Skill (`rovo:agent` + `rovo:skill`)**: Autonomous Reliability Analyst adhering to the *"No Reproduction, No Fix"* contract.
3. **Native Forge AI (`@forge/llm`)**: Claude Haiku/Sonnet inference running strictly inside Atlassian's trust boundary (no external LLM keys required), backed by a deterministic AST pattern synthesizer.
4. **Teamwork Graph (`requestTeamworkGraph`)**: Enriches bug diagnostics with linked issues, components, and ownership context.
5. **Atlassian MCP (`rovo:mcp`) + Local Antigravity MCP Server (`mcp-bridge/server.mjs`)**: Connects Jira directly to your IDE so developers fetch failing tests, run them locally, fix the bug, and sync green proof back to Jira.

---

## 🚀 Quick Deploy to Your Demo Site (`one-atlas-qncz.atlassian.net`)

```bash
cd /Users/kushgautam/.gemini/antigravity/scratch/reproforge

# 1. Install backend & UI dependencies and build the React panel
npm install
cd static/repro-panel && npm install && npm run build && cd ../..

# 2. Validate, register, deploy & install onto your demo site
forge register "ReproForge"
forge lint
forge deploy
forge install --demo-site

# 3. Get your Web Trigger URL for live Antigravity MCP <-> Jira sync
forge webtrigger
```

---

## 🧪 Run Local Verification Tests

```bash
npm test
```

MIT License — Built for Codegeist 2026.

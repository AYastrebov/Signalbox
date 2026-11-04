# CLAUDE.md

@AGENTS.md

## Claude Code specifics

The project guide is [AGENTS.md](AGENTS.md), imported above and shared with other agents. Keep project rules there and only Claude Code specifics here. `frontend/` and `sidecar/` each have their own `CLAUDE.md`, which imports the `AGENTS.md` next to it.

- **Skill:** load `.claude/skills/shoes-panel/` ([SKILL.md](.claude/skills/shoes-panel/SKILL.md)) for frontend work. Its references cover the architecture, component patterns, the style guide and the shoes controller API ([clash-api.md](.claude/skills/shoes-panel/references/clash-api.md)).
- **Design:** the `impeccable` skill (`.claude/skills/impeccable/`) handles design passes; start from [PRODUCT.md](PRODUCT.md). Its detector hooks live in your untracked `.claude/settings.local.json`, so they're per machine; `/impeccable hooks status` shows them.
- **GitHub:** use the GitHub MCP server when it's available (tools prefixed `mcp__github__`), otherwise the `gh` CLI. Spec-workflow command examples are in the skill, under "Spec-driven workflow".

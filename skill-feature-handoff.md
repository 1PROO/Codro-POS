---
name: feature-handoff
description: Run at the end of every feature. Rewrites docs/HANDOFF.md so a brand-new session can continue without any chat history.
---

# feature-handoff

Goal: the next agent has ZERO memory of this session. HANDOFF.md must be enough.

Steps:
1. Run `pnpm verify`. If anything fails, fix it first. Do not write a handoff for broken work.
2. Rewrite docs/HANDOFF.md completely (do not append) using the same headings:
   - Project state: phase, last completed feature, branch name, verify status.
   - What was done: files, tables, endpoints, important functions. Short bullets.
   - What was tested: automated tests (names + result) and the manual test list given to the user.
   - Known issues / open security findings.
   - Decisions taken: one line each. Architectural ones also go to docs/adr/NNNN-title.md.
   - Next step: ONE feature, with enough detail to start (which tables/screens it touches, which rules from AGENTS.md matter most).
3. Keep it under 120 lines. Remove anything that is no longer true.
4. Print the "Next step" to the user and suggest opening a NEW session for it.

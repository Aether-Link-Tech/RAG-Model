---
description: Team Scrum check-in rules, required update format, and Git history-rewrite safety guidelines for RAG-Model.
---

# Team Workflow & Git Rules (RAG-Model)

## 1. Every-2-Days Scrum Progress Updates

- **Cadence & Deadline**: Every 2 days, **before 12:00 noon** (strictly same day; missing by end of day = marked **absent** for that cycle, even if local work was done).
- **Initial Schedule**: Fri 5 Dec, Sun 7 Dec, Tue 9 Dec, Thu 11 Dec, Sat 13 Dec (continuing every 2 days).
- **Trigger**: The team lead (Muhammad Ayyan) will post `"update"` every 2 days without tagging individuals. Always respond the same day.
- **Required Destinations**: Post the update in **both**:
  1. Team chat
  2. A comment on the active **Jira story**
- **What Counts**: Any pushed commit (even 1 line), a Jira ticket update, a specific blocker, or `"no progress yet"`. Never stay silent.
- **Required Update Format**:

```text
[Date], [Name], [Jira story]
✅ Done: …
🎯 Next: …
🔗 PR/branch: …
🚧 Blockers: …
```

## 2. Git History Rewrite Safety (Post-Cleanup)

The `RAG-Model` commit history on GitHub was rewritten (code unchanged, commit SHAs changed).

- **Do NOT run a plain `git pull`** on any local branch that still points to pre-rewrite history — it will mix old and new history and cause conflicts/duplicates.
- **Before resetting any local branch**:
  1. Check for uncommitted changes and unpushed local commits.
  2. If there are unpushed local commits on an old-history branch, **stop and warn the user** so those commits can be safely backed up or moved over (or coordinated with Muhammad Ayyan) before resetting.
- **Standard sync procedure for clean/already-pushed branches**:
  - `git fetch origin`
  - `develop`: `git checkout develop` then `git reset --hard origin/develop` *(already done in this workspace)*
  - Feature branches: `git checkout <branch>` then `git reset --hard origin/<branch>`
- **Open PRs (#69, #70, #75)**: Already updated remotely — no action needed on them.

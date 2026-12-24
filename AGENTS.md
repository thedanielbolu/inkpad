# Rules for agents

Several agents build this app: Claude (Claude Code), Astra (Codex) and Carbon (Antigravity). Each one
picks up where the last one stopped, so every build session starts and ends with
[HANDOFF.md](HANDOFF.md).

## Before you start

1. Run `git fetch`, then read `HANDOFF.md` on the branch you will work on. If another branch is listed
   there as active, read its copy too: `git show origin/<branch>:HANDOFF.md`.
2. Check the code against the note. If they disagree, trust the code and correct the note.
3. Add a row to "Working on now" with your name, branch and files. Commit and push it, so the others can
   see it. Stay out of files another agent has claimed.

## Before you stop

Do this even if the work is unfinished or you ran out of time.

1. Add an entry at the top of the Log: date, your name, branch, what you did, what you checked and how,
   and what is left.
2. Update "Current state", "Next up", "Not tested" and "Known problems" so they are true now.
3. Remove your row from "Working on now".
4. Commit the note with your work and push the branch. Work that isn't pushed can't be picked up.

## Writing the note

- Say what you actually ran. "Tests pass" means you ran them on this code. If you skipped something, say so.
- Never edit or delete another agent's log entry. Add a new one that corrects it.
- If `HANDOFF.md` has a merge conflict, keep both sides' log entries.
- Keep it short and plain. Link to a file or commit instead of pasting code.
- This repository is public. No passwords, keys, personal details or local file paths.

## Working on the code

- Read [ARCHITECTURE.md](ARCHITECTURE.md) first. Features live in `src/features/<id>/` and don't edit each
  other.
- Work on a branch and open a pull request. Don't push to `main`, and don't merge unless the owner asks.
- Before you push, these must pass: `npm run typecheck`, `npm test`, `npm run build`.

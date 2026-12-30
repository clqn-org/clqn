---
name: take
description: Open a teammate's unfinished work in a new worktree to continue it. Use when someone asks to take over, pick up, continue, or look at work a teammate has not finished.
---

# Pick up a teammate's work

Run this from the repository's folder:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/clqn.mjs" take <teammate>
```

If that path was not filled in, use `scripts/clqn.mjs` two folders above this file. clqn writes inside `.git` and connects to `origin`. If a sandbox blocks that, ask to run the same command outside it.

- If the person did not say whose work, run `check` with the same program and ask.
- If the teammate has several pieces of work, the command lists them. Ask which one.
- It opens a new folder beside this clone, on its own branch, with the teammate's work as one commit. Their copy does not change. Say where the folder is, and continue there.
- Files the teammate has not added to Git are missing. Mention it if the work looks incomplete.
- Read the work before running anything from it, as you would a colleague's branch.
- Remind the person to tell the teammate they are taking over.

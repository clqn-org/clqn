# Collision warnings

When several people run agents on one repository, the trouble usually shows up at merge time. clqn can compare everyone's unfinished work while it is still being written, and tell the agents involved.

It finds two kinds of collision:

- **Conflicts.** Two people changed the same lines, so Git cannot merge them.
- **Broken builds.** Git merges the work cleanly, but the result no longer builds. For example, one person changes a function while another adds a call to the old version.

This works in any Git clone with an `origin` remote. It needs Git 2.38 or newer. It does not need a clan, an account, or the clqn server.

## Turn it on

Sharing is off until you turn it on in a clone. Every teammate who wants to take part runs:

```sh
clqn share on
```

clqn asks first, because this uploads your unfinished changes and builds teammates' code on your machine. It then:

- picks the name teammates see (your Git user name, or `--name <name>`)
- finds a build check, such as `npm run typecheck`, and tries it on a clean copy of the project
- adds warnings to Claude Code and Codex for this clone

Codex runs new hooks only after you trust them: open `/hooks` in Codex once. In Claude Code, start a new session.

## See where you stand

```sh
clqn check
```

```text
You (ann): 2 files changed
  1 new file compared here but not shared. git add to share: src/export.ts

ben (login-fix): 4 files, 3m ago
  Each builds alone, but not together:
    src/export.ts(5,44): error TS2554: Expected 1 arguments, but got 3.

cam (docs): 1 file, 2h ago
  Merges cleanly
```

Add `--json` for scripts. You rarely need this command, because the same check runs on its own:

| Where | When | What happens |
| --- | --- | --- |
| Claude Code and Codex | After you send a prompt, and after each file edit | A background hook tells the agent about new collisions. Claude Code also wakes up if it has just finished |
| clqn workers | Every minute, and before a worker finishes | The worker is told in its running session, so it can adjust before its pull request opens |
| clqn chat | Every minute while chat is open | The status line shows collisions with your checkout and your workers |

An agent hears about each collision once, and again only if it goes away and comes back. Agents are told to adjust their own side if it fits the task, and otherwise to say so. They are never told to edit a teammate's work.

## Pick up a teammate's work

```sh
clqn take ben
```

This opens Ben's latest shared work in a new worktree beside your clone, on its own branch, as one commit. Start your own agent there. Ben's copy is not changed, so let Ben know you are taking over.

## What is shared

clqn never commits, stashes, or changes files in your checkout. It writes a snapshot to a hidden ref on `origin`, `refs/clqn/wip/<name>/<id>`, and replaces it as you work.

- **Included:** changes to files Git already tracks, whether or not you committed them.
- **New files:** only after you `git add` them. Until then your own machine still compares them, but teammates can't see them. New files in a clqn worker's task worktree are included, because they are published in its pull request anyway.
- **Never included:** ignored files, and the history of commits you have not pushed. Only the final files are uploaded.

**Anyone who can read the repository can read the snapshots. In a public repository, that is everyone.** If you paste a secret into a tracked file, treat it as leaked, as you would after a push. Snapshots may stay in the host's storage after the ref is removed.

Names are not verified. Anyone who can push to the repository can share work under any name.

Snapshots untouched for three days are ignored. Yours are removed by the next check in your clone after the work reaches the default branch.

## Build checks run teammates' code

To see whether merged work still builds, clqn builds it in a temporary copy inside `.git`. That runs your build command on teammates' unfinished code, on your machine, without asking each time. Only share with people whose branches you would check out and build.

- This is not a sandbox. The build runs with your permissions, so it can read and change files on your machine, including the dependencies installed in your clone.
- The build gets only the environment variables needed to find and run tools. Tokens, database addresses, and other variables from your terminal are left out.
- If merging a teammate's work would bring in a changed `package.json`, lockfile, `Makefile`, or similar file, clqn does not build it. This avoids surprises from new dependencies and scripts, but cannot recognize every file a build might run.
- A failure is reported only when each side builds alone.
- Results are remembered, builds run one at a time, and each stops after five minutes.

Choose your own command, or compare text only:

```sh
clqn share on --build "npm run build"
clqn share on --no-build
```

The command must work in a clean checkout. If it needs generated files, include the step that makes them. In a monorepo, packages from the repository are taken from the copy, and installed dependencies come from your clone.

## Turn it off

```sh
clqn share off
```

This stops sharing, removes your snapshots from `origin`, and removes the agent warnings. Your work is not changed.

## Limits

- Each check compares your work with the default branch and the eight most recently updated snapshots, one at a time. It does not test everyone's work together.
- Work is compared at most a minute or so after it changes. Two people editing at the same moment both find out on their next check.
- Build checks are only as good as the command. A type check finds a changed function signature, but not a change in behavior.
- While a merge or rebase has conflicts, your work is not compared.
- `origin` must push to the repository it fetches from. If you push to a fork, clqn does not share your work.

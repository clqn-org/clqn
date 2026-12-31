# Collision warnings

When several people run agents on one repository, the trouble usually shows up at merge time. clqn can compare everyone's unfinished work while it is still being written, and use it at each step: when work is planned, while it is written, and before it is merged.

It finds two kinds of collision:

- **Conflicts.** Two people changed the same lines, so Git cannot merge them.
- **Broken builds.** Git merges the work cleanly, but the result no longer builds. For example, one person changes a function while another adds a call to the old version.

This works in any Git clone with an `origin` remote. It needs Git 2.38 or newer. It does not need a clan, an account, or the clqn server.

## Turn it on

It is off until you turn it on in a clone, and every teammate who wants to take part does so in their own. There are three ways, and they share the same settings:

- **Plugin for Claude Code or Codex.** [Install it](../README.md#use-the-plugin), then ask your agent to set up clqn. It works on its own. In Codex, trust its hooks first, because they notice your reply.
- **clqn chat.** The first time you open chat in a clone, clqn offers it once. You can change your answer any time with **Collisions** in settings (**Ctrl+S**).
- **Terminal.** Run `clqn share on`. This also adds warnings to Claude Code and Codex in this clone.

Each one first shows what would be shared and asks. An agent can't agree for you: it needs a code that clqn prints with those terms, and the code works only after you have replied since. It works once, within an hour, and only while nothing in the terms has changed. clqn sees that you replied, not what you said, so the agent is told to go on only after a clear yes. clqn then finds a build check, such as `npm run typecheck`, and tries it on a clean copy of the project.

Codex runs new hooks only after you trust them: open `/hooks` in the CLI, or **Settings > Hooks** in the ChatGPT desktop app. In Claude Code, start a new session. Hooks run on your computer, so cloud sessions are not covered.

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

Add `--json` for scripts. You rarely need this command, because the same information is used on its own:

| Where | When | What happens |
| --- | --- | --- |
| clqn's orchestrator | When it plans a task | It sees which files are being changed and by whom. It tells the worker to steer around them, or asks you whether to wait |
| clqn workers | When a task starts | The worker is told which files to leave alone unless the task needs them |
| Claude Code and Codex | When a session starts | The agent is told which files other people are changing |
| Claude Code and Codex | Before an edit with their file tools | clqn tries the edit as a merge. If it would add a conflict, the agent is stopped once and shown the teammate's lines. It can work around them, or make the edit again and it goes through |
| Claude Code and Codex | After you send a prompt, and after an edit with their file tools | A background hook compares and builds, and tells the agent about new collisions. Claude Code also wakes up if it has just finished |
| clqn workers | Every minute, and before a worker finishes | The worker is told in its running session, so it can adjust before its pull request opens |
| clqn chat | Every minute while chat is open | The sidebar lists who is changing what, and the status line shows collisions with your checkout and your workers |
| Pull requests in chat | While the pull request screen (**Ctrl+L**) is open | The selected pull request lists the open pull requests and unfinished work it conflicts with, or breaks the build with |

Changes an agent makes with shell commands, moved and deleted files, and notebooks are not checked beforehand. The next background check covers them.

An agent hears about each collision once, and again only if it goes away and comes back. Agents are told to adjust their own side if it fits the task, and otherwise to say so. They are never told to edit a teammate's work.

The pull request screen compares pull requests as text even when sharing is off, because they are already on GitHub. It builds them together, and compares them with unfinished work, only when sharing is on. It says so when something could not be compared.

## Look at or pick up a teammate's work

```sh
clqn diff ben
clqn take ben
```

`diff` shows Ben's changes to the files you are both changing. Add `--all` for everything Ben changed.

`take` opens Ben's latest shared work in a new worktree beside your clone, on its own branch, as one commit. Start your own agent there. Ben's copy is not changed, so let Ben know you are taking over.

## What is shared

clqn never commits, stashes, or changes files in your checkout. It writes a snapshot to a hidden ref on `origin`, `refs/clqn/wip/<name>/<id>`, and replaces it as you work.

- **Included:** changes to files Git already tracks, whether or not you committed them.
- **New files:** only after you `git add` them. Until then your own machine still compares them, but teammates can't see them. New files in a clqn worker's task worktree are included, because they are published in its pull request anyway.
- **Never included:** ignored files, and the history of commits you have not pushed. Only the final files are uploaded.

**Anyone who can read the repository can read the snapshots. In a public repository, that is everyone.** If you paste a secret into a tracked file, treat it as leaked, as you would after a push. Snapshots may stay in the host's storage after the ref is removed.

The names, branch or task titles, and file names of shared unfinished work are given to your team's agents, so they reach those agents' model providers. An agent whose work collides with yours, or that runs `clqn diff`, also sees your changed lines or the build errors. The names of files you have not added yet stay with your own agents.

Names are not verified. Anyone who can push to the repository can share work under any name.

Snapshots untouched for three days are ignored. Yours are removed by the next check in your clone after the work reaches the default branch.

## Build checks run teammates' code

To see whether merged work still builds, clqn builds it in a temporary copy inside `.git`. That runs your build command on teammates' unfinished code, on your machine, without asking each time. Only share with people whose branches you would check out and build.

- This is not a sandbox. The build runs with your permissions, so it can read and change files on your machine, including the dependencies installed in your clone.
- The build gets only the environment variables needed to find and run tools. Tokens, database addresses, and other variables from your terminal are left out.
- A build runs only with a `package.json`, lockfile, `Makefile`, and similar files that match your own or the current default branch. If a teammate's work brings different ones, clqn does not build it. This avoids surprises from new dependencies and scripts, but cannot recognize every file a build might run.
- A failure is reported only when each side builds alone.
- Merge programs from your Git configuration are never started. Git's own text merge is used for those files instead.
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

This stops sharing, ends any check or build that is still running for this clone, removes your snapshots from `origin`, and removes the agent warnings. Your work is not changed.

You agreed to share with one repository. If `origin` changes to another one later, clqn uploads and builds nothing until you turn sharing on again.

## Limits

- Each check compares your work with the default branch and the eight most recently updated snapshots, one at a time. It does not test everyone's work together. The planner sees only what the orchestrator's host can see, so the host's clone must share too.
- Work is compared at most a minute or so after it changes. Two people editing at the same moment both find out on their next check.
- The check before an edit uses what the last background check fetched, so it can miss changes from the last few seconds. It adds up to a second to an edit in a file a teammate is changing, and a fraction of that elsewhere.
- Build checks are only as good as the command. A type check finds a changed function signature, but not a change in behavior.
- While a merge or rebase has conflicts, your work is not compared.
- `origin` must push to the repository it fetches from. If you push to a fork, clqn does not share your work.

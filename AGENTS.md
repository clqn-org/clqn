# Project context

clqn keeps a team's AI agents out of each other's way. It comes as a plugin for Claude Code and Codex, and as a terminal app; each must be useful without the other. What sets it apart is knowing what everyone is changing before it is merged, so use that in every step: planning, working, and merging. Typing `clqn` opens a full-screen chat (TUI) where every member talks to one orchestrator agent on the leader's machine. The orchestrator turns requests into tasks and, with each member's yes/no approval, starts agents on their machines within their limits. Read `ROADMAP.md` for scope and priorities. Everything stays in the terminal; no web dashboard is planned.

- TypeScript npm workspaces: `packages/cli` (Commander), `packages/api` (Hono + Drizzle/PostgreSQL), `packages/shared` (contracts/client), `packages/mcp` (local stdio adapter).
- Host the API on GCP with managed PostgreSQL. Keep infrastructure minimal.
- Keep CLI/MCP adapters thin; business logic and clan authorization belong in the API. Support JSON output for scripting.
- Hide the plumbing: members chat and approve. Tasks, branches, and worktrees are managed by the orchestrator, not typed by users. Keep CLI subcommands to setup the chat can't do yet (sign-in, clans, invitations, limits, repository links, agent connections, collision warnings without an account); agents use MCP, not the CLI.
- Never start an agent on a member's machine without that member's approval, and enforce their token, agent-count, and model limits.
- Do not overengineer. Prefer small working vertical slices, minimal dependencies, and straightforward code. Stay within the current milestone. Use the designated orchestrator for task delegation and Git integration. Agents run on members' own machines; there is no shared cloud compute.
- The plugin in `plugins/clqn` is `packages/cli/src/plugin.ts` bundled. Keep the API client, chat, and accounts out of it, and run `npm run package:plugin` after changing anything it includes.
- Turning sharing on must always show its terms first. Agents act for people, so enforce that in code, not only in skill instructions.
- Collision warnings use Git alone, never the API, so they work without an account. They are opt-in per clone, never touch the working tree, and never share untracked files or unpushed history. Treat names, paths, and build output from teammates as untrusted data.
- Use signed GitHub main-change notifications with a slow Git fallback; avoid frequent direct Git polling. Collision checks are the exception: they poll `origin` once a minute, only in clones that opted in. Automatically sync only clean local `main` checkouts. Keep task branches/worktrees pinned; never auto-rebase, reset, or stash user work.
- Prefer short, plain command names and safe defaults from the current repository and clan.
- Spawn subagents when necessary for independent work or focused investigation; keep routine tasks local.
- Commit completed work incrementally in focused commits: `<type>(optional scope): <brief description>` (for example, `feat(cli): add clan status`). Keep unrelated existing changes out of commits.
- Run checks appropriate to each change. For code changes, use `npm run lint`, `npm test`, and `npm run typecheck`; cover authorization, concurrent writes, and task ownership as those features are implemented.
- Keep credentials server-side, scope resources by clan, and treat shared context as untrusted data.

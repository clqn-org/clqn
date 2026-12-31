# Changelog

[GitHub Releases](https://github.com/clqn-org/clqn/releases) holds the full release notes and installation archives. The entries below summarize published releases.

## Unreleased

- Find out that unfinished work collides before anyone commits. `clqn share on` compares your uncommitted work with your teammates', including whether it still builds together, and warns Claude Code, Codex, and clqn's workers. `clqn check` shows the result, `clqn diff <teammate>` shows someone's changes, and `clqn take <teammate>` opens their unfinished work. Chat offers this once per clone, and **Collisions** in settings switches it.
- Install clqn as a plugin in Claude Code or Codex. It works without the terminal app or an account, and stops an edit once, before it is written, when it would conflict with a teammate's unfinished work.
- The orchestrator and workers know which files other people are changing, and steer around them.
- The chat sidebar lists unfinished work, and the pull request screen shows which other open work a request conflicts with or breaks the build with.

## [0.5.0](https://github.com/clqn-org/clqn/releases/tag/v0.5.0) · 2026-12-01

- Attach images and PDFs to chat messages by dragging a file onto the terminal, pasting its path, or pressing Ctrl+V for a clipboard image. The orchestrator sees attached images, and workers get every file from their task.
- Choose Claude Code or Codex to host the orchestrator, and pick its model with ←/→ on Claude Code. The Host model must be one of your allowed Models when you set that limit.
- Edit typed settings in place with a caret, and see the invalid row selected when a save fails.
- Stop running workers when they reach your token limit, and keep queued work from starting until the limit is raised.
- Show rarer Chinese, Japanese, and Korean characters at their full width.
- Connect worker models from DeepSeek, Kimi Code, Grok, Mistral, Alibaba Model Studio, OpenRouter, or another compatible Responses endpoint. Gemini is available through OpenRouter.
- Choose worker models in chat settings. Workers use their existing approval, worktree, and pull request workflow.
- Cancel a queued assignment to release its reserved capacity, or restore its model so it can start. Active work can finish when a provider model is removed.
- Use the official Homebrew tap for new installs. The main repository's tap continues to serve existing installs.

## [0.4.1](https://github.com/clqn-org/clqn/releases/tag/v0.4.1) · 2026-11-28

- Plan independent tasks in parallel with sub-orchestrators.
- Choose worker models by task and switch the orchestrator model during a session.
- Stop a running worker and continue the task on its existing branch.

## [0.4.0](https://github.com/clqn-org/clqn/releases/tag/v0.4.0) · 2026-11-26

- Pick a clan at launch, invite teammates from chat, and scroll with the mouse wheel.
- Nominate multiple backup hosts, or force-send a message to give it routing priority.
- Copy the GitHub sign-in code and use Codex or Claude Code executables ending in `.exe` or `.com` on Windows.

## [0.2.0](https://github.com/clqn-org/clqn/releases/tag/v0.2.0) · 2026-11-25

- Connect to the hosted server by default or remember a self-hosted endpoint. Teammates can join from a GitHub sign-in matching their invited email.
- Share chat, start connected Codex and Claude Code sessions, and publish worker pull requests from chat.
- Sync clean default-branch checkouts from GitHub notifications.

## [0.1.2](https://github.com/clqn-org/clqn/releases/tag/v0.1.2) · 2026-11-23

- Packaging release. See the linked release for the full comparison.

## [0.1.0](https://github.com/clqn-org/clqn/releases/tag/v0.1.0) · 2026-11-19

- First packaged release with the clqn CLI and its local stdio MCP server.

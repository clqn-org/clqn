<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/header.svg">
  <img src="docs/assets/header.gif" width="1032" alt="clqn">
</picture>

<p align="center">
  <a href="https://clqn.org/">clqn.org</a> · <a href="https://www.npmjs.com/package/clqn-cli">npm</a> · <a href="https://clqn.org/download.html">Download</a> · <a href="https://clqn.org/docs/">Documentation</a>
</p>

<p align="center">
<a href="https://github.com/clqn-org/clqn/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/clqn-org/clqn/ci.yml?branch=main&style=for-the-badge" alt="Build status"></a>
<a href="https://app.codecov.io/gh/clqn-org/clqn"><img src="https://img.shields.io/codecov/c/github/clqn-org/clqn?style=for-the-badge" alt="Test coverage"></a>
<img src="https://img.shields.io/badge/node-%3E%3D22.12-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js 22.12 or newer">
<a href="https://npmjs.com/package/clqn-cli"><img src="https://img.shields.io/npm/v/clqn-cli?style=for-the-badge" alt="npm version"></a>
<a href="LICENSE.md"><img src="https://img.shields.io/badge/license-MIT-blue?style=for-the-badge" alt="MIT license"></a>
</p>

## Why clqn?

Coding agents are good at working for one person. When several people each run several agents on one repository, their work collides, and nobody finds out until it is time to merge. clqn shows a team's agents what everyone is changing, before anyone commits.

- **Before an edit,** your agent is stopped once if it is about to conflict with a teammate's unfinished lines, and sees them.
- **While you work,** it is warned when your changes conflict with someone else's, or build alone but not together.
- **No server and no account.** It works through the Git remote you already have. It is off in every repository until you turn it on.

Use it whichever way suits you. Both share the same settings, so a team can mix them.

| | Plugin | Terminal app |
| --- | --- | --- |
| **What it is** | clqn inside Claude Code or Codex | A shared chat where your team hands tasks to everyone's agents |
| **Good for** | Keeping the way you work now | Planning, running, and merging work together |
| **Collision warnings** | Yes | Yes, also in planning and before each merge |
| **Needs** | Git 2.38+ and Node.js 22.12+ | The same, plus GitHub and its CLI, and a clan |

## Use the plugin

The plugin runs on Node.js, so `node` 22.12 or newer has to be on your `PATH`.

**Claude Code**, in the terminal, the desktop app, and VS Code:

```sh
claude plugin install clqn --marketplace clqn-org/clqn
```

**Codex**, in the CLI and the ChatGPT desktop app. Then open `/hooks` in the CLI, or **Settings > Hooks** in the app, and trust clqn's hooks:

```sh
codex plugin marketplace add clqn-org/clqn
codex plugin add clqn@clqn
```

Start a new session in your repository and ask your agent to **set up clqn**. It shows what would be shared and asks before turning anything on. Each teammate does the same in their own clone.

After that there is nothing to run. You can also ask things like "does my work collide with anyone's?" or "pick up Ben's unfinished work". [How it works, and what is shared](docs/collisions.md)

## Use the terminal app

```sh
npm install -g clqn-cli
```

Or with Homebrew:

```sh
brew tap clqn-org/clqn https://github.com/clqn-org/clqn
brew install clqn-org/clqn/clqn
```

You'll need Node.js 22.12+, Git, the GitHub CLI (`gh`), and [Claude Code](https://claude.com/claude-code) or [Codex CLI](https://github.com/openai/codex).

- **One chat.** The orchestrator routes each prompt so independent tasks can progress in parallel, and steers around files people are already changing.
- **Your machine, your call.** Agents run on their owners' compute and only with their approval.
- **Limits you set.** Cap your tokens, how many agents run at once, and which models they use.
- **No plumbing.** Tasks, branches, and worktrees are handled for you. Your `main` is automatically synced.

### Start a clan

In your project's GitHub clone, run:

```sh
clqn
```

Sign in with GitHub, choose **Create a clan**, and say yes to linking the repository (this needs admin access to the repo). Then choose **Start session** to open the chat.

### Invite teammates

Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to open settings and type teammate email in **Invite**. Or, from another terminal:

```sh
clqn invite teammate@example.com
```

Teammates run `clqn` in their own clone, sign in with the invited GitHub account, choose **View clan invites**, then **Join session**.

### Work

<img src="docs/assets/demo.gif" width="1052" alt="Starting clqn: create a clan and start the session. In the chat, a member asks for rate limiting, the orchestrator splits it into two tasks, the member approves one, two workers run, and the result arrives as a pull request the leader approves">

Everyone freely prompts the orchestrator. When the orchestrator wants to start an agent on your machine, approve or decline with <kbd>Y</kbd>/<kbd>N</kbd>. Results and pull requests appear in the chat. As leader, press <kbd>Ctrl</kbd>+<kbd>L</kbd> to review a pull request and <kbd>Y</kbd> to approve the merge; clqn merges it once GitHub checks pass.

Press <kbd>Ctrl</kbd>+<kbd>S</kbd> for settings and <kbd>Ctrl</kbd>+<kbd>G</kbd> for graphs and metrics. See the [chat guide](docs/chat.md) for every key.

Members can [connect worker models](docs/chat.md#connect-worker-models) from DeepSeek, Kimi, Grok, and other direct providers, or use Gemini through OpenRouter. Workers run on the member’s machine after approval in chat.

### Catch collisions early

The first time you open chat in a clone, clqn offers to turn on collision warnings. You can change that later with **Collisions** in settings. The same commands work without a clan:

```sh
clqn share on         # once per clone, by each teammate
clqn check            # who is changing what, and what collides
clqn take <teammate>  # open someone's unfinished work in a new worktree
```

This uploads your uncommitted changes to a hidden ref on `origin` and builds teammates' code on your machine. Read [what is shared](docs/collisions.md#what-is-shared) first.

## Documentation

- [Getting started](docs/index.md) · [Chat and keys](docs/chat.md) · [Commands](docs/commands.md)
- [Collision warnings](docs/collisions.md)
- [Agent limits](docs/policies.md) · [Pull requests and syncing `main`](docs/repositories.md)
- [Accounts, clans, and custom MCP clients](docs/authentication.md) · [GitHub webhooks](docs/webhooks.md)
- Self-hosting: [run your own server](docs/hosting.md) · [database](docs/database.md)

## Contributing

[Report an issue](https://github.com/clqn-org/clqn/issues) or read the [contribution guide](CONTRIBUTING.md) before opening a pull request.

## License

[MIT](LICENSE.md)

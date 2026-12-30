# Chat and keys

Run `clqn` in your project clone. Everyone sees the same chat, and the server saves messages between sessions. The leader's `clqn` normally hosts the orchestrator.

## Set up backup hosts

The leader nominates one or more clan members by email or user ID.

```sh
clqn host alex@example.com sam@example.com
```

Run `clqn host` to see the list. Passing names replaces the list. Run `clqn host off` to clear it.

Each nominated member opens ordinary `clqn` and enables **Backup hosting** in chat settings on the device they want to use. Keep chat open with a signed-in Codex or Claude Code runtime enabled. The current host runs the orchestrator using their existing agent CLI and account. If both Codex and Claude Code are turned on, the orchestrator uses Codex.

When the active host exits normally, an opted-in backup with chat open can take over on its next check. After a disconnect, the last heartbeat expires within 45 seconds. The next host uses shared chat history and picks up unfinished requests.

One host routes messages for the clan. If a backup is already active, a returning leader or another backup waits its turn. Messages stay saved when every eligible host is offline.

## Send a message

Type a task, question, or piece of project context (up to 4,000 characters) and press **Enter**. The orchestrator routes each message and can split a single request into independent tasks. Sub-orchestrators plan in parallel on the active host's machine and AI account. The clan's **Planners** setting and available host memory determine how many can start. You can keep sending messages while they work.

Refer to a task by name when you send a follow-up. With the updated clqn on the host and on the worker's machine, an active Codex or Claude Code worker receives that update in its current session at the next runtime opportunity.

Press **Ctrl+F** to give a draft priority in routing. Task planning and approved workers can continue while the host routes it.

### Attach images and PDFs

Drag an image or PDF onto the terminal, or paste its path, to attach it. Press **Ctrl+V** to attach an image from the clipboard (macOS, and Linux with `wl-paste` or `xclip`). Each file shows as a placeholder such as `[Image #1]` in your draft; delete the placeholder to remove it. A message can carry up to 4 PNG, JPEG, GIF, WebP, or PDF files of up to 5 MB each.

Every clan member can open what you attach. The orchestrator sees attached images and the names of other files. The worker a task is delegated to gets the files from that task's request, its clarifications, and follow-ups sent before the delegation. A follow-up sent to a worker that is already running reaches it as text, with only the placeholders.

If the orchestrator needs more detail, a question appears above the composer. Press **Ctrl+Q**, type your answer, and press **Enter**.

## Approve agents

When the orchestrator wants to start an agent on your machine, you see a **Spawn** line with the task, model, and estimated tokens. Press **Ctrl+P** to focus it, use **↑ ↓** to choose if there are several, then press **Y** to approve or **N** to decline.

To approve automatically, set **Spawn approval** to **Automatic** in settings. Your [limits](policies.md) apply either way.

The **Agents** panel on the right lists each task with its worker, status, and tokens. A tilde (`~40k`) marks an estimate until the worker reports real usage.

## Stop and continue agents

Your running agents show how long they've run and a **■ Stop** button in the Agents panel. Click it, or press **Ctrl+X** (again to pick another agent), then **Y** to stop or **N** to keep it running. clqn stops the agent and hands its task back. The task's worktree and branch stay as they are, including unfinished changes.

Your approved assignments that are still queued show **Cancel**. Select one with **Ctrl+X** or click **Cancel**, then confirm with **Y**. Canceling releases the assignment and its reserved tokens.

To pick the work up again, ask in chat, for example "continue the login fix" or "address the review on the login PR". The orchestrator continues the same task with the same worker, which reopens its worktree and branch and pushes to the same pull request. A continuation needs your approval like any other delegation, and its tokens add to the task's earlier usage.

## Review pull requests

When a worker finishes code changes, clqn commits them on the task's own branch, pushes, opens a pull request, and posts the link in chat. Press **Ctrl+L** to see pull requests. The clan leader reviews the PR on GitHub, then presses **Y** to approve the merge or **N** to decline. clqn squash-merges once the GitHub checks pass. The screen also lists other open work that the pull request [collides with](collisions.md), which GitHub's own checks do not show. See the [repository workflow](repositories.md).

## Keys

On macOS, use the **Ctrl** keys: function keys usually control brightness and volume unless you hold **fn**.

| Key | Action |
| --- | --- |
| Enter | Send your message |
| Ctrl+F | Force-send your message |
| Ctrl+P (F3, Tab) | Focus spawn approvals. **↑ ↓** to choose, **Y** approve, **N** decline, **Esc** back |
| Ctrl+Q (F4) | Reply to the orchestrator's question. Press again to pick another question |
| Ctrl+X, or click Cancel or ■ Stop | Cancel a queued assignment or stop one of your running agents. Press again to pick another and **Y** to confirm |
| Ctrl+L (F6) | Pull requests. The leader presses **Y** to approve a merge or **N** to decline |
| Ctrl+S (F2) | Settings |
| Ctrl+G (F5) | Metrics. **T** or **Tab** switches between 24 hours and 7 days |
| Mouse wheel, ↑ ↓, Page Up, Page Down | Scroll chat history. **End** jumps back to the latest. To select text, hold **Option** (iTerm2, Terminal) or **Shift** (most others) while dragging |
| Ctrl+V | Attach an image from the clipboard |
| Ctrl+R | Retry a message that failed to send |
| Ctrl+C or Ctrl+D | Quit |

## Settings

Press **Ctrl+S**. Move with **↑ ↓** (or **Tab**), change a value with **← →**, type numbers or model names, then choose **Save settings**. The same form opens before the chat, where that row reads **Start session** or **Join session**. **Esc** closes settings, or goes back to the clan list before the chat opens.

| Setting | What it does |
| --- | --- |
| Spawn approval | **Manual** (default) asks before each agent starts. **Automatic** approves within your limits |
| Token limit | Total tokens your agents can use in this clan, over all time. `none` for no limit |
| Agent limit | How many of your agents can run at once. `none` for no limit |
| Planners | Clan leader only. Set how many sub-orchestrators can plan at once. Blank or `Auto` allows up to five. Available memory can lower the number on any host, including backups |
| Models | Comma-separated model IDs your agents may use. Blank allows any |
| Host model | Clan leaders and nominated backups can enter a model ID for their local orchestrator runtime. A stronger reasoning model is recommended. Blank uses the runtime default. Changes apply to new routing and planning turns |
| Worker commands | What your agents may run: **Off**, **Sandboxed** (default, inside the agent's sandbox), or **Unrestricted** |
| Agents | Which installed agent CLIs (Claude Code, Codex) the orchestrator can use |
| Worker models | Comma-separated `source:model` IDs for configured workers on this device. Blank turns those workers off |
| Backup hosting | Nominated [backup hosts](#set-up-backup-hosts) only. **On** lets this device host the orchestrator when the leader is offline |
| Collisions | Whether this clone shares its unfinished work and is warned about [collisions](collisions.md). Press **Enter** to switch. Turning it on uploads your unfinished changes to a hidden ref on `origin` and builds teammates' code on this machine |
| Invite | Leaders only. Type a teammate's email and press **Enter** to invite them. Invitations expire after seven days |
| Sign out | Revoke this computer's sign-in |

### Connect worker models

1. Install or update [Codex CLI](https://github.com/openai/codex). Set the key for the model source you want to use in the environment where you launch `clqn`.
2. Open **Ctrl+S → Worker models**, enter model IDs separated by commas, and save. Choose models with tool calling support.
3. Ask for work in chat. You can name the model in your request. The approval shows the selected model, and the task runs in the worker’s local worktree after approval.

| Model source | Account setup | Example ID |
| --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/guides/responses_api/) | `CLQN_DEEPSEEK_API_KEY` | `deepseek:deepseek-flash` |
| [Kimi Code](https://www.kimi.com/code/docs/en/third-party-tools/codex.html) | `CLQN_KIMI_API_KEY` | `kimi:k3.1-pro` |
| [Grok](https://docs.x.ai/developers/rest-api-reference/inference/responses) | `CLQN_GROK_API_KEY` | `grok:grok-4.7` |
| [Mistral](https://docs.mistral.ai/inference/conversations/responses/) | `CLQN_MISTRAL_API_KEY` | `mistral:mistral-large-4` |
| [Alibaba Model Studio](https://www.alibabacloud.com/help/en/model-studio/compatibility-with-openai-responses-api) | `CLQN_QWEN_API_KEY` | `qwen:qwen3.7-max` or `qwen:glm-5.3` |
| [OpenRouter](https://openrouter.ai/models) | `CLQN_OPENROUTER_API_KEY` | `openrouter:google/gemini-4-neon` or `openrouter:z-ai/glm-5.3-flash` |
| Custom Responses endpoint | `CLQN_RESPONSES_API_KEY` and `CLQN_RESPONSES_BASE_URL` | `responses:your-model-id` |

The custom base URL must use HTTPS and end before `/responses`. It can point to a regional API or to a provider with a compatible Responses endpoint. For OpenRouter, use the full catalog ID after `openrouter:`. OpenRouter routes the request and bills it to your OpenRouter account. The other entries send inference directly to the configured provider.

Gemini uses an OpenRouter account. A direct Google AI subscription connection needs a worker adapter that can disable repository customization discovery before it starts.

The list is saved for this clan and device. clqn shares the model IDs with the server so it can match work and enforce your **Models** setting. Use the same ID in your allowlist if you restrict models. The provider key stays in the local environment and is passed only to the selected worker runtime. The provider receives the task context needed for inference. Removing a model from **Worker models** pauses new assignments for it. Started work can finish and publish. A queued assignment can wait for the model to be restored or be canceled in the Agents panel.

## Metrics

Press **Ctrl+G** for tokens and active agents over time, tokens by member and by task, and how long messages waited in the queue.

## How tokens are counted

A worker's tokens are its input, cache writes, and output, summed over the run. They are counted as the worker streams them, so a worker that is stopped partway through still reports what it used. Cache reads are left out: each call resends the whole conversation, mostly from the prompt cache, so counting those reads would count the same context again on every call. For Codex, cached input is subtracted from input tokens.

Tokens are not dollars: cache writes and output cost more per token than plain input. Orchestrator runs are not counted.

While a task is queued or running, its estimate is reserved against your token limit. When the worker reports usage, the real count replaces the estimate. Finished work with no report counts at its estimate.

The estimate only decides whether a task can start. While your workers run, clqn adds what they have actually used to your reported usage. A worker that takes the total past your token limit is stopped, and its usage is still reported. Lowering your limit below what you have used stops running workers too. Approved tasks wait while your usage is at the limit, shown as "waiting · token limit reached" once claimed, and start once you raise it. Ask the orchestrator to continue the task after you raise your limit.

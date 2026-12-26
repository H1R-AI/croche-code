# Croche Code user guide

[Install Croche Code](../README.md#install), then run `croche-code` in the folder you want to work in. On the first start, open the displayed Studio link and approve the code with your Croche account. You can also start sign-in with `croche-code login`.

## Conversations and commands

Starting in the same folder continues its most recent conversation, including when you pass a prompt on the command line. The welcome line names a resumed conversation. The screen shows its last 100 messages and tool calls. Older ones stay in the conversation, so you can still refer to them.

| Command | What it does |
| --- | --- |
| `/new` | Start a new conversation in the same folder. |
| `/name Storage` | Name the conversation. Run `/name` to see its name. |
| `/resume` or `croche-code --resume` | Pick a conversation from this folder. Search by name, date, or short ID. Press Esc to close the picker. |
| `/model` | Pick a model between prompts. |
| `croche-code "Your prompt"` | Answer one prompt in this folder, then exit. |
| `croche-code -p "Your prompt"` | The same for scripts: only the final answer goes to stdout. Text from a pipe goes before the prompt, as in `git diff \| croche-code -p "Review this"`. |
| `croche-code --model <id>` | Start with this model. A part of the id also works, but can match a different model later. The conversation keeps the model. |
| `croche-code --thinking high` | Start with this thinking level. Options go before the prompt. With `-p` they can also go after it. |
| `/settings` | Change the theme and how the terminal looks and behaves. |
| `/usage` | Check how much of your plan you have used and when it resets, if available. |
| `/session` | See your conversation ID, model, and credits used in this run. |
| `/quit` | Close Croche Code. |
| `croche-code --help` | List command-line options. |
| `croche-code --version` | Show the version and build when reporting a problem. |

Croche Code uses your plan's development allowance. Switching models can charge for the prompt again. If quitting shows “Finishing up…”, wait or press Ctrl+C to exit. Your conversation is already saved.

## Instructions for the agent

Put your instructions in `AGENTS.md` or `CLAUDE.md`. Croche Code reads these files from `~/.croche-code/pi`, the folder you start in and its parent folders. The start screen lists the files it loaded. Restart Croche Code to apply changes.

The full prompt has a 32 KiB limit. If it is too long, Croche Code leaves your own skills and the folder's out of the prompt, but you can still call them by name. If it still cannot start, shorten the instruction files named in the startup message.

## Skills and prompt templates

Put your skills in `~/.croche-code/pi/skills` or `~/.agents/skills`. Put your templates in `~/.croche-code/pi/prompts`. In the terminal, use `/skill:name` for a skill and `/name` for a template. While a reply is running, Enter interrupts it and Alt+Enter queues your input.

Croche's skills take priority over personal skills with the same name. Built-in command names are reserved. The start screen shows skipped skills and templates. A prompt passed from the shell stays literal, including `croche-code -- "/name"`.

## Settings and themes

`/settings` saves your choices in `~/.croche-code/pi/settings.json`, in Pi's format. Put your own themes in `~/.croche-code/pi/themes`. Croche Code uses the settings for the theme, terminal, editor, images and Mermaid diagrams. It leaves all other settings in the file unused and unchanged, for example packages, models and compaction. Set the model with `/model` or in `~/.croche-code/config.json`.

## Files of a project folder

A folder can bring its own instructions for the agent: `.pi/SYSTEM.md`, `.pi/APPEND_SYSTEM.md`, `.pi/skills`, `.pi/prompts` and `.agents/skills`. Croche Code also finds `.agents/skills` in parent folders, up to the top of the Git repository, or in all of them if there is no repository. At the start it asks whether you trust the folder, and uses these files only after you choose Trust. Your answer also covers files that are added later. Change it with `/trust`.

Without a terminal, for example with `croche-code "prompt"`, Croche Code cannot ask. It then uses only a saved answer.

`AGENTS.md` and `CLAUDE.md` count without a question, as in Pi. A folder's `.pi/settings.json` stays unread even in a trusted folder, and so do its extensions, MCP servers and themes. Trust does not limit the agent. See [Permissions](#permissions-and-proxy).

## What differs from Pi

| In Pi | In Croche Code |
| --- | --- |
| `/compact` and retry | Croche handles summaries and retries. |
| `/tree`, `/fork`, `/clone`, `/import` | Croche conversations do not branch or import history. |
| `/export`, `/share` | Croche keeps conversation history. Pi's export and share commands are unavailable. |
| `/login`, `/logout` | Run `croche-code login` or `croche-code logout` in your shell. |
| `/bug`, `/changelog`, update notices | For Croche Code help, write to support@h1r.ai. |
| `/reload` | Restart Croche Code to pick up changes. |
| Extensions and MCP | Off, also in a trusted folder. |
| `/scoped-models` | Unavailable. |

## Permissions and proxy

**Permissions.** Croche Code has no built-in sandbox and does not ask before it edits files or runs commands. It runs with the permissions of the user who started it, so it can reach your files, credentials and network. If you need stronger limits, run it in a container or a virtual machine.

Behind a proxy, set `HTTPS_PROXY` before starting Croche Code. Use `NO_PROXY` for hosts you want to reach directly. The agent's commands inherit your proxy settings. If Croche Code cannot load its skills, check GitHub access and try again.

## Build a Croche app

In an empty folder, ask Croche Code to make a Croche chat app and tell it the platform. For a Node or React Native app, install Node 22.13 or later with npm first.

Approve the separate app setup sign-in when Croche Code shows the Studio link and code. Croche Code reuses the project for that folder. You need an account billed in credits to get a development key. Load the generated `.env` file only on your local server and keep it out of client bundles.

The app setup sign-in expires after 30 days of inactivity or 90 days from sign-in, whichever comes first. Calls from your app do not extend it. Apps set up with that sign-in then lose access. Ask Croche Code to set up the app again in the same folder.

## Sign out

Run `croche-code logout` to end both the Croche Code and app setup sign-ins on this computer. Apps you set up on this computer, in any folder, lose access within an hour after Cloud confirms sign-out. Keys you created in Studio continue to work. To use an app again, sign in and ask Croche Code to set it up in the same folder.

If Cloud cannot confirm sign-out, end the named sessions in Studio under **Account → Signed-in devices**. Apps can keep working until you do. If app setup is waiting for approval in another window, finish or cancel that setup, then try signing out again.

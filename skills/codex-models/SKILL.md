---
name: codex-models
description: List the models available through the user's signed-in local Codex CLI and locate the installed launcher for the Antigravity model picker and native Swarm. Use for /codex-models or when asked which Codex models can be selected.
---

# Codex models in Antigravity

Call the foreground tool `mcp_codex-delegate_worker_codex_models` with `{}`. Reply in the user's language. Report the Codex executable path, catalog source and visible model IDs from the result. Identify the default when one is marked. If the tool reports a login or discovery error, show the specific error and its suggested fix. If the source is `cache`, label the entries as cached and report the live query error in `note`. Only a live catalog can populate the gateway picker.

To open the native picker, give the installed launcher path from the result. On macOS, show `launchers.desktop` as a Finder path. Ask the user to finish active work, quit Antigravity with ⌘Q, then open that file and keep its terminal window open. For the CLI, show a command using `launchers.cli.command` followed by its `args` and `models`. Quote the paths for the user's shell. Starting the launcher refreshes the model list for that Antigravity process. Opening Antigravity normally restores the Google-account catalog.

When the user asks how to assign work, use a visible ID from the result in a short `/swarm` example. For a request to actually assign a worker, consult native `swarm` with `action: "models"`, then use `action: "add"` with that exact ID if it is present. If the current host catalog lacks it, explain the launcher option or use the `codex-delegate` skill for MCP delegation if requested. Listing models alone does not start a worker.

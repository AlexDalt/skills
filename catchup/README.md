# Catchup for OpenCode

Catchup is a review inbox for a single-user OpenCode V2 server. Open `/catchup` from the TUI home screen or any session. It does not create a conversation, send a prompt, rename a session or make a model call.

## Install locally

Add the absolute path of this package directory to the global `opencode.jsonc` on each server:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/catchup",
      "options": {
        "excludeProjects": [],
        "structuredOnlyProjects": []
      }
    }
  ]
}
```

The lists take OpenCode project IDs. Excluded projects are not indexed. Structured-only projects omit transcript excerpts. Do not install this plugin on shared servers where a server-wide inbox would expose another user's tasks. By default the index is in `opencode/catchup` under the server's XDG data directory. Give distinct server profiles separate data directories. Do not put the index in a repository, a shared directory or a synchronised folder.

## Review

- `/catchup` shows material changes and unresolved tasks. `/catchup all` also shows reviewed and historical tasks.
- `/catchup 2h`, `today`, `yesterday` and `week` narrow the period. Day boundaries use the TUI's timezone.
- Open a preview to see material changes since your last review. If a newer revision arrives while you read, Catchup alerts you without replacing the preview. Review acknowledges only the displayed revision. When older history has expired, the preview identifies the gap.
- Dismiss hides the displayed revision. Snooze defers the task; a new actionable request or failure can make it visible again.
- Reviewed blockers remain unresolved. A turn that went idle is not necessarily a completed task. Catchup can mark a narrowly requested check complete when it observes the exact command pass without a later edit. Broader tasks remain ready for review unless Catchup can establish the requested outcome.
- When direct navigation cannot be verified across locations, select the original session in OpenCode's native session picker.

The index uses public OpenCode state. It cannot reconstruct every transient event missed while disconnected. Mobile users can keep using native OpenCode alerts and answer forms or permissions in the original session. Opening a mobile session does not acknowledge a Catchup revision. The inbox itself is TUI-only.

## Checks

Run `npm --prefix catchup test` from the repository root. The tests use synthetic sessions and temporary databases; no model credentials are needed.

`node catchup/test/smoke.mjs` starts an isolated OpenCode server with linked Git worktrees. It verifies the live inbox, remote form replies and restart behaviour. It requires Git with `git worktree add --orphan` support. Set `CATCHUP_SMOKE_TUI=1` to also exercise `/catchup 2h` over HTTP with 30 sessions and open the linked worktree's session through the native picker. That check requires `script` and an executable temporary directory for OpenTUI. Set `CATCHUP_TUI_TMPDIR` if the default temporary directory is mounted with `noexec`.

To check an existing phone client, open a session with a pending form from its native notification and answer the form. Refresh Catchup on the connected TUI. The request should disappear without marking the task's other changes reviewed. This is separate from the automated HTTP form-reply check.

The timed smoke test measures when the inbox becomes visible, not how fast a person can interpret it. For a usability check, open `/catchup` with 30 sessions and time how long it takes to identify the tasks that need action and choose the first session to open. The target is 30 seconds.

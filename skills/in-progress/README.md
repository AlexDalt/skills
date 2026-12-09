# In Progress

Beta. These skills are public on purpose: try them and tell me what breaks. They're excluded from the plugin and the top-level README until they graduate to a stable bucket, they get no docs pages, and they can change or disappear without warning.

The plugin won't give you these. For skills available upstream, use:

```bash
npx skills@latest add mattpocock/skills --skill=<name>
```

- **[chief-of-staff](./chief-of-staff/SKILL.md)**: Pursue a long-running goal in a single session by co-ordinating subagents. User-invoked.
- **[research-tickets](./research-tickets/SKILL.md)**: Turn research questions into verifiable artifact tickets. User-invoked with OpenCode V2 `@research-tickets`.

To install `research-tickets` from this checkout, copy its whole folder into the research repository's `.opencode/skills/` directory, or into `~/.config/opencode/skills/` to use it across repositories. Use `@research-tickets Draft the next batch; do not publish.` for a local-only preview. Publishing requires `glab` already authenticated for the target GitLab host.

For an OpenCode V2 slash command, copy the [bundled command](./research-tickets/commands/research-tickets.md) to the research repository's `.opencode/commands/research-tickets.md`. With the skill installed, use `/research-tickets <natural language focus>`, for example `/research-tickets Focus on the next counterexample search`. Focus and constraints are optional. The command defaults to local drafts unless GitLab preparation is requested; running it is not approval to publish. `@research-tickets` remains a usable alternative.

Pass only trusted plain-text arguments: OpenCode can expand shell blocks in slash-command arguments outside tool permissions. Paste untrusted material in a normal follow-up message instead, or use normal chat with `@research-tickets`.

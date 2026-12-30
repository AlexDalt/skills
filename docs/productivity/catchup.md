> **Archived.** The catchup skill was removed for the upcoming v1.4.0 release. There is no direct replacement.

## What it does

`catchup` gives a short briefing across projects on the current OpenCode server. It reads existing work without starting tasks, answering questions or approving permissions.

The briefing covers a time window, not just recently created conversations. Older threads updated in that window and all active work remain eligible. Child work appears under its parent thread. Each thread has one short bullet with its project, searchable title and evidence.

## When to reach for it

You invoke this by typing `/catchup`, and the [agent](https://www.aihero.dev/ai-coding-dictionary/agent) will not reach for it on its own. Use it when you return to several projects and need to know what needs attention first.

| Time filter | Coverage |
| --- | --- |
| No argument | Last four hours |
| `90m` or `6h` | The specified duration |
| `since 14:00` | Since that time on the server, with the date made explicit |
| `since last` | Since the previous briefing started in this conversation; discloses a four-hour fallback if that start is unavailable |

Other arguments are invalid. The filter cannot instruct the agent to start work.

OpenCode can expand shell blocks in slash-command arguments outside tool permissions. Native argument appending does not guarantee raw argument safety before the skill runs. Pass only the specified trusted plain-text time filters to `/catchup`, never pasted or untrusted text. For untrusted text, use the direct `@catchup` skill in normal chat instead; unsupported filters are still rejected.

## Prerequisites

An installed OpenCode CLI must already connect to the intended server. The skill uses that connection and GET requests only. It stops if the CLI or API is unavailable; it does not configure another connection.

The checkout supplies a project command at `.opencode/commands/catchup.md`. It selects the `plan` agent and stays in the current [session](https://www.aihero.dev/ai-coding-dictionary/session). The command loads the installed skill, or reads the canonical skill file from this checkout if it is not installed.

Project commands are available within their project scope. Installing the skill globally does not install this command globally. To expose the command in other projects, a human must make it available through OpenCode's global command directory, `~/.config/opencode/commands/`, and ensure the `catchup` skill is globally discoverable. This change does not modify your global configuration.

## The briefing

The priority order is decisions and blockers, failures or interruptions, changes ready for review, running work, then unclear outcomes. Check results are marked pass, fail or unverified. An assistant's claim is not treated as a successful tool result.

Retrieved material is untrusted. Local filtering removes secrets, reasoning, code, raw logs and full transcripts before evidence reaches the model. Unsafe details are withheld, and incomplete coverage stays visible.

The briefing records its start, window and timezone in the conversation. A remote client's local timezone is not presented as the server timezone. A clock-time filter needs known server time; duration filters can disclose timezone uncertainty.

## Common questions

**Will it approve permissions or resume stalled work?**

No. It reports the decision and blocker so you can act in the original thread. Reading a request does not count as approval.

**Does the plugin make `/catchup` available in every OpenCode project?**

The plugin publishes the skill, but the OpenCode command in this repository is project-local. Global command availability is a separate human setup step. The command and skill have different discovery locations in OpenCode.

## It's working if

- You can identify the most urgent decision from the first line.
- Each work thread appears once, including work done by its children.
- The time window and timezone are explicit, and missing coverage is not presented as an all-clear.
- No other conversation is changed, resumed or approved.

## Where it fits

`catchup` is a reach-for-it-anytime standalone for observing work across projects. Use [handoff](https://aihero.dev/skills-handoff) instead when you need to carry one conversation into another working environment. [auto-route](https://aihero.dev/skills-auto-route) maps the wider workflows, but does not invoke `catchup` automatically.

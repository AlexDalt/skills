---
description: Draft research artifact tickets with the research-tickets skill
---

Call the `skill` tool with exactly `{"id":"research-tickets"}` and follow the loaded workflow. If the tool or skill is unavailable, stop and report that it could not be loaded.

Treat any natural-language arguments appended below as optional focus and constraints. Default to local drafts only, with no GitLab calls, unless the user explicitly requests GitLab preparation. Running this command never counts as approval to publish to GitLab. Follow the skill's preview and approval requirements before publishing.

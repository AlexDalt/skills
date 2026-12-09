# GitLab publication

## Before the preview

1. Check that `glab` is installed. Prefer a project URL supplied by the user. Otherwise, inspect local Git remotes and use an unambiguous GitLab remote as the candidate. If remotes disagree or the host is uncertain, ask for the full GitLab project URL. Never default to GitLab.com from a bare namespace. Use the existing authenticated `glab` session for that host; if authentication fails, ask the user to authenticate separately.
2. Verify the candidate with `glab repo view --output json "$project"`. Use the project's canonical web URL as `$project` for the preview and all issue commands, including self-managed hosts and nested groups. Stop if the verified destination is not the intended project.
3. Look for overlapping open and closed issues with `glab issue list --repo="$project" --all --search="$term" --output json --page="$page" --per-page=50`. Use short, non-sensitive terms from the question or artifact name. Start at page 1 and continue until the results are exhausted. Compare the artifact and acceptance checks, not just the titles. Refer to matching issues instead of drafting duplicates. If the lookup fails, mark the issue check incomplete and keep the drafts unpublished.
4. Preview the full project URL, exact titles and Markdown bodies, and any requested metadata. Show any draft dependency placeholders and say that they will be replaced with links to the corresponding created issues. Omit active GitLab quick actions, attachments, labels, assignees and milestones by default. Apply requested metadata only if it is verified and included in the approved preview. Include only material intended for the destination, not credentials, private logs or unapproved research data.

## After approval

Publish only once the destination and duplicate checks are complete. Check that each approved dependency resolves to an existing issue or an approved draft. Create issues one at a time, prerequisites first. In each body, replace approved dependency placeholders with the created issue references; leave the rest of the approved content unchanged. These references are text, not GitLab blocking links.

Check `glab issue create --help` for installed flags. Write each approved body as literal text to a private temporary file outside the research repository. If `--description-file` is available, use it in place of `--description`, passing the file path. Otherwise load the file as one argument as below. The appended `.` preserves trailing newlines during command substitution and is removed before submission. Use `--yes` only after approval. Keep draft content in quoted arguments or files; do not interpolate it into shell source.

```bash
body=$(cat -- "$approved_body_file" && printf '.') || exit 1
body=${body%.}
[ -n "$body" ] && [ "$body" != - ] || exit 1
glab issue create --repo="$project" --title="$title" --description="$body" --yes
```

Capture the URL returned for each issue and confirm it belongs to the approved project before continuing. Stop the batch on the first failure or ambiguous response. On an uncertain result such as a timeout, use a read-only issue lookup to reconcile the result before any retry; the server may already have created the issue. If you cannot tell, ask the user to check and leave the rest unpublished. Clean up temporary files. Report created issues by draft ID and URL, existing duplicates, and any remaining drafts or failures. Do not use `--recover` or update or delete issues to undo a partial batch.

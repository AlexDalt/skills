import { randomUUID } from "node:crypto"
import { isAbsolute } from "node:path"

const eventTypes = [
  "session.created", "session.renamed", "session.moved", "session.deleted",
  "session.archived", "session.unarchived", "session.viewed", "session.inbox.delivered",
  "session.inbox.enqueued", "session.inbox.cancelled", "session.inbox.delivery.changed",
  "session.status", "session.idle", "session.execution.started", "session.execution.succeeded",
  "session.execution.failed", "session.execution.interrupted", "session.retry.scheduled",
  "session.tool.success", "session.tool.failed", "session.shell.started", "session.shell.ended",
  "experimental.job.updated",
  "permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled",
]

const transcriptEvents = new Set([
  "session.inbox.delivered", "session.execution.started", "session.execution.succeeded",
  "session.execution.failed", "session.execution.interrupted", "session.retry.scheduled",
  "session.idle", "session.tool.success", "session.tool.failed", "session.shell.started",
  "session.shell.ended",
])

const requestEvents = new Set(["permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled"])
const idleInvalidatingEvents = new Set([
  "session.execution.started", "session.execution.failed", "session.execution.interrupted",
  "session.retry.scheduled", "session.inbox.enqueued", "session.inbox.delivered",
  "session.inbox.delivery.changed", "session.moved", "session.archived", "session.deleted",
])

function excerpt(text, limit = 240) {
  if (typeof text !== "string") return undefined
  const clean = text
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, "")
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[redacted]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/\-=]+/gi, "$1 [redacted]")
    .replace(/(["']?\b[\w.-]*(?:api[_-]?key|token|secret|password|passwd|authorization|credential|access[_-]?key)[\w.-]*\b["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, "$1[redacted]")
    .replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, "[redacted]")
    .replace(/(\w+:\/\/)[^\s/@]+:[^\s/@]+@/g, "$1[redacted]@")
    .replace(/\s+/g, " ").trim()
  return clean.slice(0, limit) || undefined
}

function matches(projects, session) {
  return Array.isArray(projects) && projects.some(project =>
    project === session.projectID || project === session.project || project === (session.location?.directory ?? session.directory))
}

function checkName(command) {
  if (typeof command !== "string" || /[;&|<>()`$\r\n]/.test(command)) return undefined
  const value = command.trim()
  if (/^(?:npm|pnpm|yarn|bun)(?: run)? test(?:\s|$)|^(?:pytest|vitest|jest|cargo test|go test|node --test|make test|python\d? -m pytest|dotnet test)(?:\s|$)/.test(value)) return "Tests"
  if (/^(?:(?:npm|pnpm|yarn|bun)(?: run)? lint|(?:npx )?eslint|(?:ruff|biome) check|cargo clippy)(?:\s|$)/.test(value)) return "Lint"
  if (/^(?:(?:npm|pnpm|yarn|bun)(?: run)? typecheck|(?:npx )?tsc --noEmit|mypy)(?:\s|$)/.test(value)) return "Type check"
  if (/^(?:(?:npm|pnpm|yarn|bun)(?: run)? build|cargo build|go build|make build|dotnet build)(?:\s|$)/.test(value)) return "Build"
}

function requestedCheck(message) {
  if (typeof message?.text !== "string" || message.files?.length || message.agents?.length || message.skills?.length) return
  const text = message.text.trim()
  const quoted = /^(?:[Pp]lease )?[Rr]un `([A-Za-z0-9_./:@+-]+(?: +[A-Za-z0-9_./:@+-]+)*)`\.?$/.exec(text)
  const bare = /^(?:[Pp]lease )?[Rr]un ((?:npm|pnpm|yarn|bun)(?: run)? (?:test|lint|typecheck|build)|pytest|vitest|jest|cargo (?:test|build|clippy)|go (?:test|build)|node --test|make (?:test|build)|python\d? -m pytest|dotnet (?:test|build))\.?$/.exec(text)
  const command = quoted?.[1] ?? bare?.[1]
  if (checkName(command)) return command
}

function settledReply(messages) {
  let candidate
  let reply
  for (const [index, message] of messages.entries()) {
    if (message.type === "user") candidate = undefined
    if (message.type === "idle") {
      if (candidate && message.outcome === "succeeded") reply = candidate
      candidate = undefined
    }
    if (message.type !== "assistant") continue
    candidate = undefined
    const content = message.content ?? []
    if (message.error || message.retry || (message.finish && message.finish !== "stop") ||
      content.some(part => part.type === "tool")) continue
    const text = content.filter(part => part.type === "text" && part.text?.trim()).map(part => part.text)
    if (!text.length) continue
    candidate = { index, text, id: message.id }
    if (message.time?.completed != null) reply = candidate
  }
  return reply
}

function transcript(messages, factsOnly, previous, directory) {
  const lastPrompt = messages.findLastIndex(message => message.type === "user")
  const lastIdle = messages.findLastIndex(message => message.type === "idle")
  const boundary = messages.findLastIndex((message, index) =>
    message.type === "idle" && index < (lastPrompt < 0 ? lastIdle : lastPrompt))
  const firstPrompt = messages.find(message => message.type === "user")
  const requested = requestedCheck(messages[lastPrompt])
  const exactRequest = requested && requested === requestedCheck(firstPrompt) &&
    !messages.slice(boundary + 1, lastPrompt).some(message => message.type === "user")
  const promptAt = messages[lastPrompt]?.time?.created
  const settled = settledReply(messages)
  const previousProse = previous?.structuredOnly === false ? previous : undefined
  const evidence = {
    goal: factsOnly ? undefined : previousProse?.goal ??
      excerpt(messages.find(message => message.type === "user" && message.text?.trim())?.text),
    reply: factsOnly ? undefined : settled ? excerpt(settled.text.join(" ")) : previousProse?.reply,
    resultID: settled?.id ?? previous?.resultID,
    reported: Boolean(settled && settled.index > Math.max(boundary, lastPrompt)),
    checks: [], changes: [],
  }
  const files = new Set()
  const edits = []
  const checks = []
  let order = 0
  let at = 0

  function markChange(paths, time) {
    edits.push({ order, time, recorded: paths.length > 0 })
    for (const path of paths) {
      const name = excerpt(path, 160)
      if (name && files.size < 20) files.add(name)
    }
  }

  function markCheck(command, exit, time, stopped, started, eligible) {
    const name = checkName(command)
    if (!name || (!Number.isFinite(exit) && !stopped)) {
      markChange([], time)
      return
    }
    const status = stopped ? "interrupted" : exit === 0 ? "passed" : "failed"
    checks.push({
      name, status, order, time, started,
      eligible: eligible && (started == null || promptAt == null || started >= promptAt),
      exact: exactRequest && command === requested,
    })
  }

  let lastTurnEvidence = 0
  let exactCheck
  for (let index = boundary + 1; index < messages.length; index++) {
    const message = messages[index]
    order++
    const time = message.time?.completed ?? message.time?.created
    at = Math.max(at, time ?? 0)
    if (message.type === "idle") {
      evidence.idle = message.outcome
      evidence.idleAt = time
      evidence.unsettled = false
      evidence.retryAt = undefined
    }
    if (message.type === "user") {
      evidence.unsettled = true
      evidence.retryAt = undefined
    }
    if (message.type !== "idle") lastTurnEvidence = index
    if (message.type === "shell") {
      if (message.status === "running") {
        evidence.unsettled = true
        markChange([], time)
      } else {
        const shellDirectory = message.cwd ?? message.workdir
        markCheck(message.command, message.exit, time, ["timeout", "killed"].includes(message.status),
          message.time?.created, index > lastPrompt && ["exited", "completed"].includes(message.status) &&
          typeof shellDirectory === "string" && isAbsolute(shellDirectory) && shellDirectory === directory)
      }
    }
    if (message.type === "synthetic" || message.type === "compaction") markChange([], time)
    if (message.type !== "assistant") continue
    evidence.retryAt = message.retry?.at
    evidence.unsettled = true
    for (const part of message.content ?? []) {
      order++
      if (part.type !== "tool") continue
      const tool = part.state
      const input = tool?.input
      const completedAt = part.time?.completed ?? time
      at = Math.max(at, completedAt ?? 0)
      if (tool?.status === "completed" && ["apply_patch", "edit", "multiedit", "write"].includes(part.name)) {
        markChange([input?.filePath, input?.path], completedAt)
      }
      if (["completed", "error"].includes(tool?.status) && ["bash", "shell"].includes(part.name)) {
        const exit = tool.metadata?.exit ?? tool.metadata?.exitCode
        const workdir = tool.metadata?.cwd ?? input?.workdir
        const inSession = typeof workdir === "string" && isAbsolute(workdir) && workdir === directory &&
          (input?.workdir == null || input.workdir === directory)
        markCheck(input?.command, exit, completedAt, tool.status === "error" && exit === 0,
          part.time?.ran ?? part.time?.created ?? message.time?.created,
          index > lastPrompt && tool.status === "completed" && part.executed !== false && inSession)
      } else if (!["read", "grep", "glob", "list"].includes(part.name) &&
        !(tool?.status === "completed" && ["apply_patch", "edit", "multiedit", "write"].includes(part.name))) {
        markChange([], completedAt)
      }
    }
    if (message.snapshot?.files?.length && !edits.some(edit => edit.recorded && edit.order > order - (message.content?.length ?? 0))) {
      markChange(message.snapshot.files, time)
    } else {
      for (const file of message.snapshot?.files ?? []) {
        const name = excerpt(file, 160)
        if (name && files.size < 20) files.add(name)
      }
    }
  }

  evidence.at = at
  evidence.modified = edits.some(edit => edit.recorded)
  evidence.changes = [...files]
  evidence.checks = checks.map(({ name, status, order, time, started, exact, eligible }) => {
    const stale = status === "passed" && edits.some(edit =>
      edit.order > order || (edit.time != null && (started ?? time) != null && edit.time > (started ?? time)))
    if (exact) exactCheck = eligible && !stale && status === "passed" ? { name, time } : undefined
    return { name, status, stale, ...(stale ? { note: "Passed before a later edit." } : {}) }
  }).slice(-8)
  if (exactCheck && evidence.idle === "succeeded" && lastIdle > lastTurnEvidence &&
    (exactCheck.time == null || evidence.idleAt == null || exactCheck.time <= evidence.idleAt) &&
    settled?.index === lastTurnEvidence && settled.index > lastPrompt &&
    !settled.text.some(text => /\?|\b(?:please|let me know|tell me|i need|you need to|confirm|awaiting|waiting for)\b/i.test(text))) {
    evidence.verifiedCheck = exactCheck.name
    evidence.verifiedCheckAt = exactCheck.time
    evidence.verifiedPromptAt = promptAt
    evidence.verifiedReplyAt = messages[settled.index].time?.completed
  }
  return evidence
}

function transcriptKey(session, factsOnly) {
  const time = session.time ?? {}
  return JSON.stringify([time.busy, time.idle, session.outcome, session.location?.directory ?? session.directory, factsOnly, 4])
}

function idleProvesNoFollowUps(snapshot, native, evidence) {
  return snapshot?.empty === true && Number.isFinite(evidence.verifiedPromptAt) &&
    Number.isFinite(evidence.verifiedReplyAt) && Number.isFinite(evidence.idleAt) &&
    evidence.verifiedPromptAt <= evidence.verifiedReplyAt &&
    (evidence.verifiedCheckAt == null || evidence.verifiedCheckAt <= snapshot.at) &&
    evidence.verifiedReplyAt <= snapshot.at && (native.time?.busy ?? 0) <= snapshot.at &&
    snapshot.at <= evidence.idleAt
}

function cachedTranscript(native, factsOnly, previous, requestOnly) {
  if (!previous?.evidence || previous.structuredOnly !== factsOnly) return false
  const key = transcriptKey(native, factsOnly)
  return previous.transcriptCheckpoint === key &&
    (requestOnly || previous.checkpoint === JSON.stringify([native.time?.updated, key]))
}

function activity(active, native, evidence, now) {
  const hint = active?.type ?? active
  const time = native.time ?? {}
  const idleAt = Math.max(time.idle ?? 0, evidence.idleAt ?? 0)
  const busyAfterIdle = time.busy > idleAt
  if (hint === "retry" && (active.at === undefined || active.at > idleAt)) return "retry"
  if ([true, "running", "busy"].includes(hint) && (active.at === undefined || active.at > idleAt)) return "running"
  if (hint === "unknown") return "unknown"
  if (hint === "idle" && (active.outcome || !evidence.unsettled) &&
    (active.at === undefined || active.at >= Math.max(time.busy ?? 0, evidence.at))) return "idle"
  if (busyAfterIdle && evidence.retryAt > now && hint !== false) return "retry"
  if (busyAfterIdle || (evidence.unsettled && (!idleAt || evidence.at > idleAt))) return "unknown"
  return idleAt || evidence.idle || native.outcome ? "idle" : "unknown"
}

function status(requests, active, outcome, evidence, options) {
  if (requests.length) return ["input", "Waiting for input", "Open the pending request."]
  if (active === "retry") return ["working", "Waiting to retry", "Check again after the retry."]
  if (active === "running") return ["working", "Execution running", "Check again when execution stops."]
  if (options.background?.some(job => job.status === "running")) {
    return ["working", "Background work running", "Check again when background work stops."]
  }
  if (options.queued) return ["working", "Follow-up queued", "Check again after the queued work."]
  if (options.background?.some(job => job.status === "cancelled")) {
    return ["blocked", "Background work cancelled", "Review the work before resuming."]
  }
  if (options.background?.some(job => job.status === "error")) {
    return ["blocked", "Background work failed", "Inspect the background failure in the session."]
  }
  if (active === "unknown") {
    if (evidence.reported && !outcome) return ["review", "Assistant reply reported", "Review the reply."]
    return ["unknown", "Execution status unknown", "Open the session to check its status."]
  }
  if (outcome === "failed") return ["blocked", "Execution failed", "Inspect the failure in the session."]
  if (outcome === "interrupted") return ["blocked", "Execution interrupted", "Review the work before resuming."]
  const recentChecks = new Map(evidence.checks.map(check => [check.name, check]))
  const checks = [...recentChecks.values()]
  if (checks.some(check => check.status === "failed")) return ["blocked", "A check failed", "Inspect the failed check."]
  if (checks.some(check => check.status === "interrupted")) return ["review", "A check was interrupted", "Review or rerun the check."]
  if (checks.some(check => check.stale)) return ["review", "A check passed before a later edit", "Rerun the check."]
  if (outcome === "succeeded" && evidence.verifiedCheck && options.coverage !== "degraded" &&
    !options.background?.length && !options.pendingBackground && !options.followUpsUnknown) {
    return ["complete", `Requested check passed: ${evidence.verifiedCheck}`, "No further action recorded."]
  }
  if (evidence.modified && checks.some(check => check.status === "passed")) {
    return ["review", "Changes recorded and checks passed", "Review the recorded changes and confirm the task result."]
  }
  if (evidence.reported) return ["review", "Assistant reply reported", "Review the reply."]
  if (evidence.modified) return ["review", "Changes recorded", "Review the changes and run checks."]
  if (checks.length) return ["review", "Checks recorded", "Review the check results."]
  return ["review", outcome === "succeeded" ? "Execution stopped without verified results" : "Session idle", "Open the session to review."]
}

export function normalise(native, { messages, permissions = [], forms = [] } = {}, options = {}) {
  const { previous, settings = {}, now = Date.now() } = options
  const factsOnly = options.factsOnly ?? (settings.factsOnly === true || matches(settings.structuredOnlyProjects, native))
  const directory = native.location?.directory ?? native.directory
  const transcriptCheckpoint = transcriptKey(native, factsOnly)
  const usedCache = messages === undefined && cachedTranscript(native, factsOnly, previous, options.requestOnly)
  const evidence = messages === undefined
    ? usedCache ? previous.evidence : transcript([], factsOnly, previous, directory)
    : transcript(messages, factsOnly, previous, directory)
  const requests = [...permissions.map(request => ({ request, kind: "permission" })),
    ...forms.map(request => ({ request, kind: "form" }))]
    .filter(({ request }) => typeof request.id === "string" && (request.sessionID === undefined || request.sessionID === native.id))
    .map(({ request, kind }) => ({ id: request.id, kind, sessionID: native.id, directory }))
  requests.sort((left, right) => left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id))
  const active = activity(options.active, native, evidence, now)
  const hintOutcome = options.active?.at >= Math.max(native.time?.busy ?? 0, native.time?.idle ?? 0, evidence.idleAt ?? 0)
    ? options.active.outcome : undefined
  const executionOutcome = hintOutcome ?? (native.time?.idle > (evidence.idleAt ?? 0) ? native.outcome : evidence.idle) ?? native.outcome
  const newerExecution = evidence.idleAt != null && Math.max(native.time?.busy ?? 0, native.time?.idle ?? 0) > evidence.idleAt
  const [state, outcome, nextAction] = status(requests, active, executionOutcome, evidence, {
    ...options,
    followUpsUnknown: newerExecution ||
      (options.followUpsUnknown && !idleProvesNoFollowUps(options.idleSnapshot, native, evidence)),
  })
  const at = Math.max(native.time?.updated ?? 0, evidence.at) || native.time?.created || now
  const baselineAt = options.baselineAt ?? options.baseline
  return {
    id: native.id, parentID: native.parentID, projectID: native.projectID, directory,
    project: factsOnly ? native.projectID : excerpt(native.project?.name ?? native.project ?? native.projectID),
    title: factsOnly ? "Session" : excerpt(native.title) ?? "Session",
    goal: evidence.goal, reply: evidence.reply, resultID: evidence.resultID, structuredOnly: factsOnly,
    at, observedAt: now, viewed: native.time?.viewed, state, outcome, nextAction, activity: active,
    requests, checks: evidence.checks, changes: evidence.changes,
    baseline: Number.isFinite(baselineAt) && at <= baselineAt,
    coverage: options.coverage ?? "complete",
    eventHistory: options.eventHistory,
    checkpoint: usedCache ? previous.checkpoint : JSON.stringify([native.time?.updated, transcriptCheckpoint]),
    transcriptCheckpoint, evidence,
  }
}

function dataArray(value) {
  const data = value?.data ?? value
  if (!Array.isArray(data)) throw new TypeError("Expected an OpenCode list response")
  return data
}

export async function collectSnapshot(ctx, native, options = {}) {
  const { previous, settings = ctx.options ?? {}, active, dirty, requestOnly, signal } = options
  const factsOnly = options.factsOnly ?? (settings.factsOnly === true || matches(settings.structuredOnlyProjects, native))
  const readTranscript = dirty || previous?.coverage === "degraded" ||
    !cachedTranscript(native, factsOnly, previous, requestOnly) ||
    (!requestOnly && [true, "running", "busy", "retry"].includes(active?.type ?? active))
  const input = { sessionID: native.id }
  const requestOptions = { signal }
  const [messages, permissions, forms, queued, jobs] = await Promise.allSettled([
    readTranscript ? Promise.resolve().then(() => ctx.session.context(input, requestOptions)).then(dataArray) : undefined,
    Promise.resolve().then(() => ctx.permission.list(input, requestOptions)).then(dataArray),
    Promise.resolve().then(() => ctx.session.form.list(input, requestOptions)).then(dataArray),
    typeof ctx.session.inbox?.list === "function"
      ? Promise.resolve().then(() => ctx.session.inbox.list(input, requestOptions)).then(dataArray) : undefined,
    typeof ctx.experimental?.job?.list === "function"
      ? Promise.resolve().then(() => ctx.experimental.job.list({ ...input, descendants: true }, requestOptions)).then(dataArray) : undefined,
  ])
  const degraded = [messages, permissions, forms, queued, jobs].some(result => result.status === "rejected")
  const retained = kind => previous?.requests?.filter(request => request.kind === kind) ?? []
  const background = new Map(options.background?.map(job => [job.id, job]))
  for (const job of jobs.value ?? []) {
    if (job?.id) background.set(job.id, job)
  }
  const idleAt = Math.max(native.time?.idle ?? 0, native.time?.busy ?? 0)
  return normalise(native, {
    messages: messages.value,
    permissions: permissions.value ?? retained("permission"),
    forms: forms.value ?? retained("form"),
  }, {
    ...options, factsOnly, coverage: degraded ? "degraded" : options.coverage,
    queued: options.queued || queued.value?.length > 0,
    background: [...background.values()].filter(job => job.status === "running" || (job.at ?? job.time?.completed ?? 0) >= idleAt),
    idleSnapshot: options.readIdleSnapshot?.(),
    pendingBackground: jobs.value?.length > 0,
    followUpsUnknown: queued.value === undefined || jobs.value === undefined,
  })
}

function excluded(row, settings) {
  return matches(settings.excludeProjects ?? settings.excludedProjects, row) ||
    matches(settings.excludeDirectories ?? settings.excludedDirectories, row)
}

export async function applyCachedPrivacy(inbox, settings, now, deleted = new Set()) {
  const rows = new Map((await inbox.listSessions()).map(row => [row.id, row]))
  for (const row of rows.values()) {
    if (excluded(row, settings) || deleted.has(row.id)) {
      await inbox.remove(row.id, now)
      rows.delete(row.id)
    } else if ((settings.factsOnly === true || matches(settings.structuredOnlyProjects, row)) &&
      (row.structuredOnly !== true || row.goal !== undefined || row.reply !== undefined ||
        row.evidence?.goal !== undefined || row.evidence?.reply !== undefined || row.title !== "Session" || row.project !== row.projectID)) {
      const { goal, reply, evidence, ...rest } = row
      const safe = { ...rest, title: "Session", project: row.projectID, structuredOnly: true, observedAt: now }
      await inbox.observe(safe)
      rows.set(row.id, safe)
    }
  }
  return rows
}

async function activeSessions(ctx, signal) {
  if (typeof ctx.session?.active !== "function") return undefined
  const response = await ctx.session.active({}, { signal })
  const value = response?.data ?? response
  if (value == null || typeof value !== "object") throw new TypeError("Expected an OpenCode active session response")
  return value
}

async function getSession(ctx, id, signal) {
  try {
    const response = await ctx.session.get({ sessionID: id }, { signal })
    const session = response?.data ?? response
    return session?.id === id ? { session } : {}
  } catch (error) {
    signal?.throwIfAborted()
    const missing = error?.status === 404 || error?.response?.status === 404 ||
      error?._tag === "Session.NotFoundError" || error?.message === `Session not found: ${id}`
    return { missing }
  }
}

export async function reconcile(ctx, inbox, options = {}) {
  const { settings = ctx.options ?? {}, signal, dirty = new Set(), live = new Map(), deleted = new Set(),
    transcriptDirty, requestOnly = new Set(), jobs = [], queued = new Map(), idleSnapshots, eventHistory } = options
  const now = typeof options.now === "function" ? options.now() : options.now ?? Date.now()
  const previousRows = await applyCachedPrivacy(inbox, settings, now, deleted)
  const sessions = new Map()
  const cursors = new Set()
  let listed = false
  let cursor
  let coverage = "complete"
  const partial = options.partial && typeof ctx.session.get === "function"
  if (partial) {
    for (const id of dirty) {
      signal?.throwIfAborted()
      if (deleted.has(id)) continue
      const { session, missing } = await getSession(ctx, id, signal)
      if (session) sessions.set(id, session)
      else if (missing) {
        if (previousRows.has(id)) await inbox.remove(id, now)
      } else {
        coverage = "degraded"
      }
    }
  } else {
    try {
      do {
        signal?.throwIfAborted()
        const page = await ctx.session.list({ limit: 100, cursor }, { signal })
        for (const row of dataArray(page)) {
          if (typeof row?.id !== "string") throw new TypeError("Expected an OpenCode session")
          if (sessions.has(row.id)) throw new TypeError("Duplicate OpenCode session")
          sessions.set(row.id, row)
        }
        if (!page.cursor || typeof page.cursor !== "object") throw new TypeError("Expected an OpenCode cursor")
        cursor = page.cursor.next
        if (cursor != null && (typeof cursor !== "string" || !cursor || cursors.has(cursor))) {
          throw new TypeError("Invalid OpenCode cursor")
        }
        cursors.add(cursor)
      } while (cursor != null)
      listed = true
    } catch {
      signal?.throwIfAborted()
      coverage = "degraded"
    }
  }

  let active
  try {
    if (!partial) active = await activeSessions(ctx, signal)
  } catch {
    coverage = "degraded"
    signal?.throwIfAborted()
  }
  const sourceCoverage = coverage
  const rows = []
  for (const native of sessions.values()) {
    signal?.throwIfAborted()
    if (excluded(native, settings) || native.time?.archived != null || deleted.has(native.id)) {
      if (previousRows.has(native.id)) await inbox.remove(native.id, now)
      continue
    }
    const hint = live.get(native.id)
    const running = active instanceof Set ? active.has(native.id) : active instanceof Map ? active.get(native.id) : active?.[native.id]
    const snapshot = await collectSnapshot(ctx, native, {
      ...options, settings, now, signal, coverage: sourceCoverage, previous: previousRows.get(native.id),
      dirty: options.forceTranscript || (transcriptDirty ?? (partial ? undefined : dirty))?.has(native.id),
      requestOnly: partial && requestOnly.has(native.id),
      active: hint ?? running ?? (active ? false : undefined),
      background: jobs.filter(job => job.sessionID === native.id || job.parents?.has(native.id)),
      queued: Boolean(queued.get(native.id)?.size),
      readIdleSnapshot: () => idleSnapshots?.get(native.id),
    })
    signal?.throwIfAborted()
    if (snapshot.coverage === "degraded") coverage = "degraded"
    await inbox.observe(snapshot)
    rows.push(snapshot)
  }
  for (const row of previousRows.values()) {
    signal?.throwIfAborted()
    if (!listed || sessions.has(row.id)) continue
    if (typeof ctx.session.get === "function") {
      const { session, missing } = await getSession(ctx, row.id, signal)
      if (session && (excluded(session, settings) || session.time?.archived != null)) {
        await inbox.remove(row.id, now)
        continue
      }
      if (!missing) {
        coverage = "degraded"
        continue
      }
    }
    await inbox.remove(row.id, now)
  }
  return { coverage, rows, eventHistory }
}

function activityHint(event) {
  const at = event.created ?? Date.now()
  if (event.type === "session.status") return { type: event.data.status?.type, at }
  if (event.type === "session.execution.started") return { type: "running", at }
  if (event.type === "session.retry.scheduled") return { type: "retry", at }
  if (event.type.startsWith("session.execution.")) return { type: "idle", at, outcome: event.type.split(".").at(-1) }
  if (event.type === "session.idle") return { type: "idle", at }
}

function jobKey(job) {
  return JSON.stringify([job.sessionID, job.kind, job.shellID ?? job.childSessionID ?? job.jobID ?? job.path ?? job.id])
}

export function startObserver(ctx, inbox, options = {}) {
  const now = options.now ?? Date.now
  const baselineAt = options.baselineAt ?? now()
  const interval = options.interval ?? 30_000
  const leaseTime = Math.max(30_000, interval * 3)
  const owner = randomUUID()
  const controller = new AbortController()
  const { signal } = controller
  let dirty = new Set()
  let transcriptDirty = new Set()
  let otherEvents = new Set()
  let deleted = new Set()
  const live = new Map()
  const jobs = new Map()
  const queued = new Map()
  const idleSnapshots = new Map()
  let leased = false
  let subscription
  let idleRegistration
  let pending
  let scheduled
  let stopping
  let coverage = "pending"
  let eventHistory = typeof ctx.event?.subscribe === "function" ? "live" : "unavailable"
  let fullScan = true
  let recoverTranscript = false
  let reconnect
  let lastSuccessfulScan

  function loseEventHistory() {
    eventHistory = "gap"
    fullScan = true
    recoverTranscript = true
    live.clear()
    queued.clear()
    idleSnapshots.clear()
    for (const job of jobs.values()) {
      if (job.status === "running") job.status = "unknown"
    }
  }

  function schedule() {
    if (signal.aborted || scheduled) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      void refresh(false)
    }, 100)
    scheduled.unref?.()
  }

  function subscribe() {
    if (subscription || typeof ctx.event?.subscribe !== "function") return
    clearTimeout(reconnect)
    reconnect = undefined
    const connection = new AbortController()
    subscription = connection
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: eventTypes, signal: connection.signal })) {
          if (signal.aborted || connection.signal.aborted) break
          const id = event.data?.sessionID ?? event.data?.form?.sessionID ?? event.data?.info?.sessionID
          if (!id) continue
          const hint = activityHint(event)
          if (hint) {
            const earlier = live.get(id)
            if (!earlier || earlier.at <= hint.at) {
              live.set(id, { ...hint, outcome: hint.outcome ?? (hint.type === "idle" && earlier?.type === "idle" ? earlier.outcome : undefined) })
            }
          }
          const idleSnapshot = idleSnapshots.get(id)
          if (idleSnapshot && idleInvalidatingEvents.has(event.type) &&
            (event.created == null || event.created >= idleSnapshot.at)) {
            idleSnapshots.delete(id)
          }
          if (event.type === "session.deleted" || event.type === "session.archived") live.delete(id)
          if (event.type === "session.deleted") deleted.add(id)
          if (event.type === "session.deleted" || event.type === "session.archived") {
            queued.delete(id)
            for (const [key, job] of jobs) {
              job.parents.delete(id)
              if (job.sessionID === id && !job.parents.size) jobs.delete(key)
            }
          }
          if (event.type === "session.inbox.enqueued" && event.data.inboxID) {
            if (!queued.has(id)) queued.set(id, new Set())
            queued.get(id).add(event.data.inboxID)
          }
          if (event.type === "session.inbox.cancelled" || event.type === "session.inbox.delivered") {
            queued.get(id)?.delete(event.data.inboxID)
            if (!queued.get(id)?.size) queued.delete(id)
          }
          if (event.type === "experimental.job.updated" && event.data.info) {
            const info = event.data.info
            const key = jobKey(info)
            const at = info.time?.completed ?? event.created ?? now()
            const previous = jobs.get(key)
            if (!previous || previous.at <= at) {
              jobs.set(key, { id: key, sessionID: id, at, status: info.status, parents: previous?.parents ?? new Set() })
              for (const parent of previous?.parents ?? []) dirty.add(parent)
            }
          }
          if (transcriptEvents.has(event.type)) transcriptDirty.add(id)
          if (!requestEvents.has(event.type)) otherEvents.add(id)
          dirty.add(id)
          schedule()
        }
      } catch {
      } finally {
        if (subscription === connection) {
          subscription = undefined
          if (!signal.aborted && !connection.signal.aborted) {
            loseEventHistory()
            reconnect = setTimeout(() => {
              reconnect = undefined
              void refresh(false)
            }, Math.min(interval, 1_000))
            reconnect.unref?.()
          }
        }
      }
    })()
  }

  async function renew() {
    if (signal.aborted) return false
    const owned = leased
    leased = !inbox.claim || await inbox.claim(owner, now(), leaseTime)
    if (!leased) {
      subscription?.abort()
      subscription = undefined
      if (owned) loseEventHistory()
    } else if (!idleRegistration && typeof ctx.session.hook === "function") {
      idleRegistration = Promise.resolve().then(() => ctx.session.hook("experimental.idle", event => {
        if (signal.aborted || !leased) return
        const { sessionID, background } = event
        if (subscription) idleSnapshots.set(sessionID, { at: now(), empty: background.length === 0 })
        for (const job of jobs.values()) job.parents.delete(sessionID)
        for (const info of background) {
          const key = jobKey(info)
          const job = jobs.get(key) ?? {
            id: key, sessionID: info.sessionID, status: "running", at: now(), parents: new Set(),
          }
          if (job.status === "unknown") job.status = "running"
          job.parents.add(sessionID)
          jobs.set(key, job)
        }
        dirty.add(sessionID)
        otherEvents.add(sessionID)
        schedule()
      })).catch(() => undefined)
    }
    return leased
  }

  function refresh(full = true) {
    if (full) fullScan = true
    if (signal.aborted) return Promise.resolve({ coverage })
    if (pending) return pending
    pending = (async () => {
      try {
        if (!await renew() || signal.aborted) return { coverage }
        subscribe()
        const changes = dirty
        const contextChanges = transcriptDirty
        const requestOnly = new Set([...changes].filter(id => !otherEvents.has(id)))
        const removals = deleted
        const partial = !fullScan && typeof ctx.session.get === "function"
        const forceTranscript = recoverTranscript
        fullScan = false
        recoverTranscript = false
        dirty = new Set()
        transcriptDirty = new Set()
        otherEvents = new Set()
        deleted = new Set()
        const result = await reconcile(ctx, inbox, {
          ...options, now, baselineAt, signal, dirty: changes, live: new Map(live), deleted: removals,
          partial, forceTranscript, transcriptDirty: contextChanges, requestOnly, eventHistory, idleSnapshots,
          jobs: [...jobs.values()].map(job => ({ ...job, parents: new Set(job.parents) })),
          queued: new Map([...queued].map(([id, items]) => [id, new Set(items)])),
        })
        if (!partial || result.coverage === "degraded") coverage = result.coverage
        if (!signal.aborted && !partial && result.coverage === "complete") lastSuccessfulScan = now()
        if (result.coverage === "degraded") fullScan = true
        for (const [key, job] of jobs) {
          if (job.status !== "running" && !job.parents.size && now() - job.at > leaseTime) jobs.delete(key)
        }
        const update = { ...result, coverage, eventHistory }
        await options.onUpdate?.(update)
        return update
      } catch {
        if (!signal.aborted) coverage = "degraded"
        return { coverage }
      } finally {
        pending = undefined
        if (dirty.size && !reconnect) schedule()
      }
    })()
    return pending
  }

  const timer = setInterval(() => void refresh(), interval)
  timer.unref?.()
  void refresh()
  return {
    refresh,
    get coverage() { return coverage },
    get eventHistory() { return eventHistory },
    get lastSuccessfulScan() { return lastSuccessfulScan },
    stop() {
      stopping ??= (async () => {
        controller.abort()
        subscription?.abort()
        clearInterval(timer)
        clearTimeout(scheduled)
        clearTimeout(reconnect)
        await pending
        await (await idleRegistration)?.dispose?.()
        if (leased) await inbox.release?.(owner)
      })()
      return stopping
    },
  }
}

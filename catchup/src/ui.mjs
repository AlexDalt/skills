const periods = ["changed", "2h", "today", "yesterday", "week", "all"]
const states = ["input", "blocked", "interrupted", "review", "working", "complete", "paused"]
const attention = new Set(["input", "blocked", "interrupted", "review"])

export function parsePeriod(input = "", now = Date.now()) {
  const period = input.trim() || "changed"
  if (!Number.isFinite(now)) throw new Error("Invalid time")
  if (!periods.includes(period)) throw new Error("Use /catchup 2h, today, yesterday, week or all.")
  if (period === "all" || period === "changed") return { mode: period }
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  if (period === "yesterday") {
    const yesterday = new Date(midnight)
    yesterday.setDate(yesterday.getDate() - 1)
    return { mode: "changed", from: yesterday.getTime(), until: midnight.getTime() }
  }
  if (period === "today") {
    const tomorrow = new Date(midnight)
    tomorrow.setDate(tomorrow.getDate() + 1)
    return { mode: "changed", from: midnight.getTime(), until: tomorrow.getTime() }
  }
  return { mode: "changed", from: now - (period === "2h" ? 7_200_000 : 7 * 86_400_000), until: now }
}

function text(value) {
  return typeof value === "string" ? value : JSON.stringify(value)
}

function freshness(snapshot) {
  const lastScan = Number.isFinite(snapshot.lastSuccessfulScan)
    ? new Date(snapshot.lastSuccessfulScan).toLocaleString()
    : "none"
  const coverage = snapshot.sourceCoverage === "complete"
    ? "Source coverage complete"
    : snapshot.sourceCoverage === "pending"
      ? "Source scan pending"
      : snapshot.sourceCoverage === "degraded"
        ? "Source coverage incomplete; activity may be stale"
        : "Source coverage unavailable; activity may be stale"
  return `${coverage} | last successful scan: ${lastScan}`
}

function group(row) {
  if (row.reviewed && attention.has(row.state)) return "Reviewed unresolved"
  if (row.state === "working") return "Working"
  if (row.state === "complete") return "Completed"
  if (row.state === "paused") return "Paused"
  if (row.state === "input") return "Input needed"
  if (row.state === "blocked" || row.state === "interrupted") return "Blocked"
  return "Ready for review"
}

export function registerCatchup(context, api) {
  let active = false
  let disposed = false
  let stopPreview
  const dialog = context.ui.dialog
  const notify = message => context.ui.toast?.show({ title: "Catchup", message })

  function projectLabel(row) {
    if (row.project?.trim() && row.project !== row.projectID) return row.project
    const name = row.projectID ? context.data?.project?.get?.(row.projectID)?.name : undefined
    if (name?.trim() && name !== row.projectID) return name
    return row.directory?.split(/[\\/]/).filter(Boolean).at(-1) || row.projectID || ""
  }

  async function choose(options, actions = []) {
    let intent
    const selected = await dialog.select({
      ...options,
      actions: actions.map(({ value, ...action }) => ({
        ...action,
        onTrigger: () => {
          intent = value
          dialog.clear()
        },
      })),
    })
    return intent ?? selected
  }

  async function open(row, request) {
    const sessionID = request?.sessionID ?? row.id
    const directory = request?.directory ?? (sessionID === row.id ? row.directory : undefined)
    const location = context.location ?? context.data?.location?.default?.()
    const knownLocation = context.data?.session?.get?.(sessionID)?.location
    const sameLocation = location && knownLocation
      && [...new Set([...Object.keys(location), ...Object.keys(knownLocation)])]
        .every(key => location[key] === knownLocation[key])
    if (directory && location?.directory === directory && sameLocation && context.ui.router?.navigate) {
      context.ui.router.navigate({ type: "session", sessionID })
      return true
    }
    await dialog.alert({
      title: "Open session in the native picker",
      message: `${row.title || "(Untitled)"}\nSession: ${sessionID}\nDirectory: ${directory ?? "Not confirmed"}\nSelect this session in the native picker. Catchup will not move it or change its directory.`,
    })
    if (context.keymap.dispatch) {
      await context.keymap.dispatch("session.list")
      return true
    }
    notify("The native session picker is unavailable. Use /sessions and the displayed session ID.")
    return false
  }

  async function preview(displayed) {
    const result = await api.preview({ id: displayed.id, revision: displayed.revision, now: Date.now() })
    const row = result.row && structuredClone(result.row)
    if (!row || row.id !== displayed.id || row.revision !== displayed.revision) {
      await dialog.alert({ title: "Snapshot unavailable", message: "This revision is unavailable. Refresh the inbox before acting." })
      return "refresh"
    }
    const details = [
      ["Session", `${row.title || "(Untitled)"} (${row.id})`],
      ["Revision", row.revision],
      ["State", row.state],
      ["Project", projectLabel(row)],
      ["Directory", row.directory],
      ["Updated", row.at == null ? undefined : new Date(row.at).toLocaleString()],
      ["Expires", row.expiresAt == null ? undefined : new Date(row.expiresAt).toLocaleString()],
      ["Since your review", row.delta ? [
        row.delta.sinceRevision == null ? "No previous reviewed revision." : `Since revision ${row.delta.sinceRevision}:`,
        ...row.delta.items,
        ...(row.delta.items.length ? [] : ["No retained changes to show."]),
        ...(row.delta.incomplete ? ["Incomplete evidence: earlier history is unavailable."] : []),
        ...(row.delta.availableFrom == null ? [] : [`Evidence available from ${new Date(row.delta.availableFrom).toLocaleString()}.`]),
      ].join("\n") : undefined],
      ["Outcome", row.outcome],
      ["Next action", row.nextAction],
      ["Goal", row.goal],
      ["Checks", row.checks],
      ["Changes", row.changes],
      ["Coverage", row.coverage],
      ["History", row.history],
      ["Requests", row.requests],
    ].filter(([, value]) => value !== undefined && value !== null)
    let latestRevision = Math.max(row.revision, row.latestRevision ?? row.revision)
    let closed = false
    let timer
    const stop = () => {
      closed = true
      clearTimeout(timer)
    }
    stopPreview = stop
    const schedule = () => {
      if (closed || disposed) return
      timer = setTimeout(async () => {
        if (closed || disposed) return
        try {
          const snapshot = await api.overview({ mode: "all", now: Date.now() })
          const current = snapshot.rows.find(item => item.id === row.id)
          const revision = Math.max(current?.latestRevision ?? 0, current?.revision ?? 0)
          if (!closed && !disposed && revision > latestRevision) {
            latestRevision = revision
            notify(`Newer revision ${revision} is available. Revision ${row.revision} remains frozen; refresh the inbox to see new activity.`)
          }
        } catch {
        } finally {
          schedule()
        }
      }, 5_000)
      timer.unref?.()
    }
    schedule()
    try {
      while (!disposed) {
        const action = await dialog.select({
          title: `Catchup: revision ${row.revision} (frozen)${latestRevision > row.revision ? ` | Newer revision ${latestRevision} available; refresh to view` : ""}`,
          options: [
            ...details.map(([title, value], index) => ({
              title,
              value: `detail:${index}`,
              description: text(value),
              category: "Displayed snapshot",
            })),
            ...[
              ["Open parent session", "open"],
              ...(row.requests ?? []).map((request, index) => [
                `Open ${request.kind} owner: ${request.sessionID} (${request.id})`,
                `request:${index}`,
              ]),
              ["Mark displayed revision reviewed", "review"],
              ["Dismiss displayed revision", "dismiss"],
              ["Snooze displayed revision", "snooze"],
              ["Refresh inbox", "refresh"],
              ["Back", "back"],
            ].map(([title, value]) => ({ title, value, category: "Actions" })),
          ],
        })
        if (!action || action === "back") return
        if (action.startsWith("detail:")) {
          const [title, value] = details[Number(action.slice(7))]
          await dialog.alert({ title, message: text(value) })
          continue
        }
        if (action === "refresh") return action
        if (action === "open" || action.startsWith("request:")) {
          const request = action === "open" ? undefined : row.requests[Number(action.slice(8))]
          if (await open(row, request)) return "opened"
          continue
        }
        let until
        if (action === "snooze") {
          const duration = await dialog.select({
            title: `Snooze revision ${row.revision}`,
            options: [
              { title: "One hour", value: 3_600_000 },
              { title: "One day", value: 86_400_000 },
            ],
          })
          if (duration === undefined) continue
          until = Date.now() + duration
        }
        if (!["review", "dismiss", "snooze"].includes(action)) continue
        const result = await api.act({
          id: row.id,
          revision: row.revision,
          type: action,
          now: Date.now(),
          ...(until === undefined ? {} : { until }),
        })
        if (!result.ok) {
          await dialog.alert({ title: "Action not saved", message: "The displayed revision could not be changed. Refresh before retrying." })
        }
        return "refresh"
      }
    } finally {
      stop()
      if (stopPreview === stop) stopPreview = undefined
    }
  }

  async function filters(current, rows) {
    const kind = await dialog.select({
      title: "Catchup filters",
      options: [
        { title: "Period", value: "period" },
        { title: "Project", value: "project" },
        { title: "State", value: "state" },
        { title: "Clear all filters", value: "clear" },
      ],
    })
    if (!kind) return current
    if (kind === "clear") return { period: "all" }
    if (kind === "project") rows = (await api.overview({ mode: "all", now: Date.now() })).rows
    const options = kind === "period"
      ? periods.map(value => ({ title: value, value }))
      : kind === "state"
        ? [{ title: "All states", value: "*" }, ...states.map(value => ({ title: value, value }))]
        : [
          { title: "All projects", value: "*" },
          ...Array.from(new Map(rows.map(row => [row.projectID, projectLabel(row)])).entries())
            .filter(([id]) => id)
            .map(([value, title]) => ({ title: title || value, value })),
        ]
    const value = await dialog.select({ title: `Filter by ${kind}`, options })
    if (value === undefined) return current
    const key = kind === "project" ? "projectID" : kind
    return { ...current, [key]: value === "*" ? undefined : value }
  }

  async function run(input = "") {
    let selectedFilters
    try {
      parsePeriod(input)
      selectedFilters = { period: input.trim() || "changed" }
    } catch (error) {
      await dialog.alert({ title: "Catchup period", message: error.message })
      return
    }
    if (active || disposed) return
    active = true
    const collapsed = new Set(["Reviewed unresolved", "Working", "Completed"])
    let snapshot
    let snapshotFreshness
    let refresh = true
    try {
      while (!disposed) {
        if (refresh) {
          notify("Refreshing activity...")
          const now = Date.now()
          snapshot = await api.overview({
            ...parsePeriod(selectedFilters.period, now),
            now,
            ...(selectedFilters.projectID ? { projectID: selectedFilters.projectID } : {}),
            ...(selectedFilters.state ? { state: selectedFilters.state } : {}),
          })
          snapshotFreshness = freshness(snapshot)
          refresh = false
          notify(snapshot.sourceCoverage === "complete" ? `Activity refreshed. ${snapshotFreshness}` : snapshotFreshness)
        }
        const options = []
        if (Number.isFinite(snapshot.baselineAt)) options.push({
          title: `Installation start: ${new Date(snapshot.baselineAt).toLocaleString()}`,
          value: "status:baseline",
          category: "Coverage",
        })
        if (snapshot.historyIncomplete === true || snapshot.historySource === "unreplayed") options.push({
          title: "Earlier disconnected changes may be unavailable",
          description: "A successful current scan does not replay all earlier activity.",
          value: "status:history",
          category: "Coverage",
        })
        for (const heading of ["Input needed", "Blocked", "Ready for review", "Working", "Completed", "Paused", "Reviewed unresolved"]) {
          const rows = snapshot.rows.filter(row => group(row) === heading)
          if (!rows.length) continue
          const requests = rows.reduce((count, row) => count + (row.requests?.length ?? 0), 0)
          const count = heading === "Input needed"
            ? `${rows.length} task${rows.length === 1 ? "" : "s"}, ${requests} request${requests === 1 ? "" : "s"}`
            : rows.length
          options.push({
            title: `${collapsed.has(heading) ? "+" : "-"} ${heading} (${count})`,
            value: `group:${heading}`,
            category: heading,
          })
          if (collapsed.has(heading)) continue
          for (const row of rows) options.push({
            title: `${row.title || "(Untitled)"} (${row.id})`,
            description: `${projectLabel(row)} | ${row.state} | ${new Date(row.at).toLocaleString()} | Outcome: ${row.outcome ?? ""} | Next: ${row.nextAction ?? ""} | revision ${row.revision}`,
            value: `row:${row.id}`,
            category: heading,
          })
        }
        options.push(
          { title: `Hidden attention: ${snapshot.hiddenAttention ?? 0}. Reveal all`, value: "reveal", category: "Controls" },
          { title: "Filter period, project or state", value: "filter", category: "Controls" },
          { title: "Refresh", value: "refresh", category: "Controls" },
        )
        const selected = await choose({
          title: `Catchup: ${selectedFilters.period} | ${snapshotFreshness} | manual refresh`,
          options,
        }, [
          { bind: "ctrl+r", title: "Refresh", selection: "none", value: "refresh" },
          { bind: "ctrl+f", title: "Filter", selection: "none", value: "filter" },
        ])
        if (!selected) break
        if (selected.startsWith("group:")) {
          const heading = selected.slice(6)
          if (collapsed.has(heading)) collapsed.delete(heading)
          else collapsed.add(heading)
        } else if (selected.startsWith("row:")) {
          const row = snapshot.rows.find(row => row.id === selected.slice(4))
          if (!row) continue
          const action = await preview(row)
          if (action === "opened") break
          refresh = action === "refresh"
        } else if (selected === "filter") {
          selectedFilters = await filters(selectedFilters, snapshot.rows)
          refresh = true
        } else if (selected === "reveal") {
          selectedFilters = { period: "all" }
          collapsed.clear()
          refresh = true
        } else if (selected === "refresh") refresh = true
      }
    } catch (error) {
      await dialog.alert({ title: "Catchup unavailable", message: error.message || String(error) })
    } finally {
      active = false
    }
  }

  context.keymap.layer(() => ({
    mode: "global",
    commands: [{
      id: "catchup.open",
      title: "Catchup: review activity",
      group: "Catchup",
      palette: true,
      slash: { name: "catchup", arguments: true },
      run,
    }],
  }))
  return () => {
    disposed = true
    stopPreview?.()
  }
}

const { Database, DatabaseSync } = process.versions.bun
  ? await import("bun:sqlite")
  : await import("node:sqlite")
const SQLite = Database ?? DatabaseSync
const retention = 30 * 86_400_000
const priority = ["input", "blocked", "failed", "interrupted", "review", "ready", "working", "paused", "complete"]
const urgentStates = new Set(["input", "blocked", "failed", "interrupted"])
const resolvedStates = new Set(["complete", "completed", "done", "resolved"])
const blockerStates = new Set(["blocked", "failed", "interrupted"])
const deltaLimit = 12

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

const serialise = value => JSON.stringify(canonical(value))
const sortedEvidence = items => (items ?? []).map(serialise).sort()
const byID = (left, right) => left.id.localeCompare(right.id)
const stateOf = snapshot => snapshot.state === "unknown" ? "paused" : snapshot.state ?? "paused"

function material(members) {
  return serialise(members.map(snapshot => ({
    id: snapshot.id,
    state: stateOf(snapshot),
    structuredOnly: snapshot.structuredOnly === true,
    goal: snapshot.goal,
    reply: snapshot.reply,
    resultID: snapshot.resultID,
    outcome: snapshot.outcome,
    nextAction: snapshot.nextAction,
    target: snapshot.target,
    run: snapshot.run,
    runID: snapshot.runID,
    runMarker: snapshot.runMarker,
    requests: sortedEvidence(snapshot.requests),
    changes: sortedEvidence(snapshot.changes),
    checks: sortedEvidence(snapshot.checks),
    decisions: sortedEvidence(snapshot.decisions),
  })))
}

function historicalFacts(snapshot) {
  const {
    id, parentID, projectID, directory, at, observedAt, viewed, state, baseline, coverage,
  } = snapshot
  return {
    id, parentID, projectID, directory, at, observedAt, viewed, state, baseline, coverage,
    title: "Session",
    project: projectID,
    structuredOnly: true,
  }
}

function urgency(members) {
  return new Set(members.flatMap(snapshot => {
    const state = stateOf(snapshot)
    const evidence = [
      ...(snapshot.requests ?? []).map(request => serialise([snapshot.id, "request", request.id ?? request, request.kind])),
      ...(snapshot.decisions ?? []).map(decision => serialise([snapshot.id, "decision", decision])),
    ]
    if (urgentStates.has(state)) {
      evidence.push(serialise([snapshot.id, state, snapshot.outcome, snapshot.nextAction, snapshot.run ?? snapshot.runID ?? snapshot.runMarker]))
    }
    return evidence
  }))
}

function familyID(snapshot, snapshots) {
  const path = []
  while (snapshot.parentID) {
    const cycle = path.indexOf(snapshot.id)
    if (cycle !== -1) return path.slice(cycle).sort()[0]
    path.push(snapshot.id)
    const parent = snapshots.get(snapshot.parentID)
    if (!parent) return snapshot.parentID
    snapshot = parent
  }
  return snapshot.id
}

function families(snapshots) {
  const groups = new Map()
  for (const snapshot of snapshots.values()) {
    const id = familyID(snapshot, snapshots)
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(snapshot)
  }
  for (const members of groups.values()) members.sort(byID)
  return groups
}

function memberEvidence(members, field) {
  return members.flatMap(snapshot => (snapshot[field] ?? []).map(value => {
    if (value && typeof value === "object") return { ...value, sessionID: snapshot.id }
    return value
  }))
}

const requestKey = request => serialise([request.id ?? request, request.kind])
const requestLabel = request => [request.kind, request.id].filter(Boolean).join(" ")

function addedEvidence(before, after, key = serialise) {
  const existing = new Set((before ?? []).map(key))
  return (after ?? []).filter(item => !existing.has(key(item)))
}

function recordChanges(family, previous, members, add) {
  const bySession = new Map(previous.map(member => [member.id, member]))
  const memberIDs = new Set(members.map(member => member.id))
  if (previous.some(member => member.id !== family && !memberIDs.has(member.id))) {
    add("Child session left this family")
  }
  for (const member of members) {
    const before = bySession.get(member.id)
    const joined = !before && previous.length > 0 && member.id !== family
    if (joined) add("Child session joined this family")
    for (const request of addedEvidence(before?.requests, member.requests, requestKey)) {
      add(`Request ${joined ? "pending" : "opened"}: ${requestLabel(request)}`)
    }
    for (const request of addedEvidence(member.requests, before?.requests, requestKey)) {
      add(`Request resolved: ${requestLabel(request)}`)
    }
    if (addedEvidence(before?.decisions, member.decisions).length) add("Decision requested")
    if (addedEvidence(member.decisions, before?.decisions).length) add("Decision resolved")
    if (before && blockerStates.has(stateOf(before)) && !blockerStates.has(stateOf(member))) add("Blocker cleared")
    for (const check of addedEvidence(before?.checks, member.checks)) {
      if (check.name && check.status) add(`${check.name}: ${check.status}${check.stale ? " before a later edit" : ""}`)
    }
    for (const change of addedEvidence(before?.changes, member.changes)) {
      if (typeof change === "string" && change) add(`Changed: ${change}`)
    }
    if (member.outcome && member.outcome !== before?.outcome) add(member.outcome)
    else if (stateOf(member) !== (before && stateOf(before))) add(`State: ${stateOf(member)}`)
    else if (member.nextAction !== before?.nextAction) add(member.nextAction)
    if (member.reply && member.reply !== before?.reply) add(member.reply)
    else if (member.resultID && member.resultID !== before?.resultID) add("New result recorded")
  }
}

function rank(snapshot) {
  if (snapshot.requests?.length || snapshot.decisions?.length) return 0
  const index = priority.indexOf(stateOf(snapshot))
  return index < 0 ? priority.length : index
}

function makeRow(record, members, now) {
  const { family: id, revision, reviewed, dismissed, snooze_until: snoozeUntil } = record
  const ordered = [...members].sort((left, right) => (
    rank(left) - rank(right) || right.at - left.at || byID(left, right)
  ))
  const lead = ordered[0]
  const root = members.find(snapshot => snapshot.id === id) ?? lead
  const requests = memberEvidence(ordered, "requests")
  const decisions = memberEvidence(ordered, "decisions")
  const degraded = members.find(snapshot => snapshot.coverage && snapshot.coverage !== "complete")
  return {
    ...root,
    id,
    revision,
    state: requests.length || decisions.length ? "input" : stateOf(lead),
    at: Math.max(...members.map(snapshot => snapshot.at)),
    outcome: lead.outcome ?? root.outcome,
    reply: lead.reply ?? root.reply,
    nextAction: lead.nextAction ?? root.nextAction,
    requests,
    decisions,
    changes: memberEvidence(ordered, "changes"),
    checks: memberEvidence(ordered, "checks"),
    coverage: degraded?.coverage ?? root.coverage,
    reviewed: Boolean(reviewed),
    dismissed: Boolean(dismissed),
    snoozed: snoozeUntil !== null && snoozeUntil > now,
    snoozeUntil,
    urgent: urgency(members).size > 0,
    members,
  }
}

export function openInbox(file) {
  const db = new SQLite(file)
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        snapshot TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS revisions (
        revision INTEGER PRIMARY KEY AUTOINCREMENT,
        family TEXT NOT NULL,
        members TEXT NOT NULL,
        recorded_at INTEGER NOT NULL,
        current INTEGER NOT NULL,
        baseline INTEGER NOT NULL,
        reviewed INTEGER NOT NULL DEFAULT 0,
        dismissed INTEGER NOT NULL DEFAULT 0,
        snooze_until INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS current_revision ON revisions(family) WHERE current = 1;
      CREATE INDEX IF NOT EXISTS revision_history ON revisions(family, recorded_at);
      CREATE TABLE IF NOT EXISTS pruned_history (
        family TEXT PRIMARY KEY
      );
      CREATE TABLE IF NOT EXISTS pruned_revisions (
        family TEXT NOT NULL,
        revision INTEGER NOT NULL,
        reviewed INTEGER NOT NULL,
        PRIMARY KEY (family, revision)
      );
      CREATE TABLE IF NOT EXISTS worker_lease (
        slot INTEGER PRIMARY KEY CHECK (slot = 1),
        owner TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `)
  } catch (error) {
    db.close()
    throw error
  }

  const sql = {
    sessions: db.prepare("SELECT snapshot FROM sessions ORDER BY id"),
    putSession: db.prepare(`
      INSERT INTO sessions (id, snapshot) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot
    `),
    deleteSession: db.prepare("DELETE FROM sessions WHERE id = ?"),
    current: db.prepare("SELECT * FROM revisions WHERE current = 1 AND family = ?"),
    currents: db.prepare("SELECT * FROM revisions WHERE current = 1"),
    latest: db.prepare("SELECT MAX(revision) AS revision FROM revisions WHERE family = ?"),
    retire: db.prepare("UPDATE revisions SET current = 0 WHERE current = 1 AND family = ?"),
    addRevision: db.prepare(`
      INSERT INTO revisions (family, members, recorded_at, current, baseline, snooze_until)
      VALUES (?, ?, ?, 1, ?, ?)
    `),
    revision: db.prepare("SELECT * FROM revisions WHERE family = ? AND revision = ?"),
    history: db.prepare(`
      SELECT revision, members, recorded_at FROM revisions
      WHERE family = ? AND revision BETWEEN ? AND ?
      ORDER BY revision
    `),
    acknowledged: db.prepare(`
      SELECT MAX(revision) AS revision FROM (
        SELECT revision FROM revisions WHERE family = ? AND revision <= ? AND reviewed = 1
        UNION ALL
        SELECT revision FROM pruned_revisions WHERE family = ? AND revision <= ? AND reviewed = 1
      )
    `),
    lastPruned: db.prepare(`
      SELECT MAX(revision) AS revision FROM pruned_revisions
      WHERE family = ? AND revision BETWEEN ? AND ?
    `),
    review: db.prepare("UPDATE revisions SET reviewed = 1 WHERE family = ? AND revision = ?"),
    dismiss: db.prepare("UPDATE revisions SET dismissed = 1 WHERE family = ? AND revision = ?"),
    snooze: db.prepare("UPDATE revisions SET snooze_until = ? WHERE family = ? AND revision = ?"),
    markPruned: db.prepare(`
      INSERT INTO pruned_revisions (family, revision, reviewed)
      SELECT family, revision, reviewed FROM revisions WHERE current = 0 AND recorded_at < ?
    `),
    prune: db.prepare("DELETE FROM revisions WHERE current = 0 AND recorded_at < ?"),
    compactPruned: db.prepare(`
      WITH prefix AS MATERIALIZED (
        SELECT family, MAX(revision) AS last_pruned, MAX(CASE WHEN reviewed = 1 THEN revision END) AS last_reviewed
        FROM pruned_revisions AS pruned
        WHERE NOT EXISTS (
          SELECT 1 FROM revisions WHERE family = pruned.family AND revision < pruned.revision
        )
        GROUP BY family
      )
      DELETE FROM pruned_revisions
      WHERE EXISTS (
        SELECT 1 FROM prefix WHERE family = pruned_revisions.family
        AND revision < last_pruned AND revision IS NOT last_reviewed
      )
    `),
    legacyPruned: db.prepare("SELECT 1 FROM pruned_history WHERE family = ?"),
    clearLegacyPruned: db.prepare("DELETE FROM pruned_history WHERE family = ?"),
    clearPruned: db.prepare("DELETE FROM pruned_revisions WHERE family = ?"),
    revisions: db.prepare("SELECT revision, family, members FROM revisions"),
    scrub: db.prepare("UPDATE revisions SET members = ? WHERE revision = ?"),
    deleteRevision: db.prepare("DELETE FROM revisions WHERE revision = ?"),
    claim: db.prepare(`
      INSERT INTO worker_lease (slot, owner, expires_at) VALUES (1, ?, ?)
      ON CONFLICT(slot) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
      WHERE worker_lease.owner = excluded.owner OR worker_lease.expires_at <= ?
    `),
    release: db.prepare("DELETE FROM worker_lease WHERE slot = 1 AND owner = ?"),
  }

  function transaction(callback, begin = "BEGIN IMMEDIATE") {
    db.exec(begin)
    try {
      const result = callback()
      db.exec("COMMIT")
      return result
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }

  function listSessions() {
    return sql.sessions.all().map(record => JSON.parse(record.snapshot))
  }

  function snapshots() {
    return new Map(listSessions().map(snapshot => [snapshot.id, snapshot]))
  }

  function prune(now) {
    const cutoff = now - retention
    if (sql.markPruned.run(cutoff).changes) {
      sql.prune.run(cutoff)
      sql.compactPruned.run()
    }
  }

  function updateFamily(id, before, after, now) {
    if (material(before) === material(after)) return
    const previous = sql.current.get(id)
    sql.retire.run(id)
    if (after.length === 0) return
    const oldUrgency = urgency(before)
    const newUrgency = [...urgency(after)].some(item => !oldUrgency.has(item))
    const snoozeUntil = newUrgency ? null : previous?.snooze_until ?? null
    const baseline = after.every(snapshot => snapshot.baseline === true)
    sql.addRevision.run(id, JSON.stringify(after), now, Number(baseline), snoozeUntil)
  }

  function updateFamilies(before, sessions, now) {
    const after = families(sessions)
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      updateFamily(id, before.get(id) ?? [], after.get(id) ?? [], now)
    }
    prune(now)
  }

  function observe(snapshot) {
    const scrubbed = transaction(() => {
      const sessions = snapshots()
      const before = families(sessions)
      const at = snapshot.at ?? Date.now()
      const normalised = { ...snapshot, at, state: stateOf(snapshot) }
      const previous = sessions.get(snapshot.id)
      const turningOnStructuredOnly = normalised.structuredOnly === true && previous?.structuredOnly !== true
      if (normalised.structuredOnly === true) {
        normalised.title = "Session"
        normalised.project = normalised.projectID
        delete normalised.goal
        delete normalised.reply
        if (normalised.evidence) {
          const { goal, reply, ...facts } = normalised.evidence
          normalised.evidence = facts
        }
      }
      if (previous && material([previous]) === material([normalised])) normalised.baseline = previous.baseline
      if (turningOnStructuredOnly) {
        for (const record of sql.revisions.all()) {
          const members = JSON.parse(record.members)
          if (!members.some(member => member.id === snapshot.id)) continue
          const scrubbedMembers = members.map(member => member.id === snapshot.id ? historicalFacts(member) : member)
          sql.scrub.run(JSON.stringify(scrubbedMembers), record.revision)
        }
      }
      sql.putSession.run(normalised.id, JSON.stringify(normalised))
      sessions.set(normalised.id, normalised)
      updateFamilies(before, sessions, snapshot.observedAt ?? at)
      return turningOnStructuredOnly
    })
    if (scrubbed) db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  }

  function remove(id, now = Date.now()) {
    transaction(() => {
      const sessions = snapshots()
      const before = families(sessions)
      const parentID = sessions.get(id)?.parentID
      sql.deleteSession.run(id)
      sessions.delete(id)
      for (const snapshot of sessions.values()) {
        if (snapshot.parentID !== id) continue
        const relinked = { ...snapshot, parentID: parentID === id ? undefined : parentID }
        sessions.set(relinked.id, relinked)
        sql.putSession.run(relinked.id, JSON.stringify(relinked))
      }
      updateFamilies(before, sessions, now)
      for (const record of sql.revisions.all()) {
        if (record.family === id) {
          sql.deleteRevision.run(record.revision)
          continue
        }
        const members = JSON.parse(record.members)
        if (!members.some(snapshot => snapshot.id === id || snapshot.parentID === id)) continue
        const remaining = members.filter(snapshot => snapshot.id !== id).map(snapshot => (
          snapshot.parentID === id ? { ...snapshot, parentID: undefined } : snapshot
        ))
        if (remaining.length) sql.scrub.run(JSON.stringify(remaining), record.revision)
        else sql.deleteRevision.run(record.revision)
      }
      sql.clearLegacyPruned.run(id)
      sql.clearPruned.run(id)
    })
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  }

  function overview({ mode = "changed", now = Date.now(), from, until, projectID, state } = {}) {
    return transaction(() => {
      const groups = families(snapshots())
      const rows = []
      let hiddenAttention = 0
      for (const record of sql.currents.all()) {
        const row = makeRow(record, groups.get(record.family), now)
        row.at = record.baseline
          ? Math.max(...JSON.parse(record.members).map(member => member.at))
          : record.recorded_at
        if (mode !== "all") {
          if (row.dismissed || row.snoozed) continue
          if (record.baseline && !row.urgent && row.state !== "working") continue
          if (row.reviewed && row.state === "paused") continue
          if (resolvedStates.has(row.state) && (row.reviewed || record.recorded_at < now - retention)) continue
        }
        if ((from !== undefined && row.at < from) || (until !== undefined && row.at >= until) ||
          (projectID !== undefined && row.projectID !== projectID) || (state !== undefined && row.state !== state)) {
          if (row.urgent && !row.dismissed && !row.snoozed) hiddenAttention++
          continue
        }
        rows.push(row)
      }
      rows.sort((left, right) => rank(left) - rank(right) || right.at - left.at || byID(left, right))
      const historyCoverage = from != null && from < now - retention ? "degraded" : "complete"
      return { rows, hiddenAttention, historyCoverage }
    }, "BEGIN")
  }

  function preview(id, revision, now = Date.now()) {
    return transaction(() => {
      prune(now)
      const latest = sql.current.get(id)
      const record = revision === undefined ? latest : sql.revision.get(id, revision)
      if (!record) return undefined
      const sinceRevision = sql.acknowledged.get(id, record.revision, id, record.revision).revision
      const lastPruned = sql.lastPruned.get(id, sinceRevision ?? 0, record.revision).revision
      const missingHistory = lastPruned !== null || (sinceRevision === null && Boolean(sql.legacyPruned.get(id)))
      const records = sinceRevision === record.revision
        ? []
        : sql.history.all(id, lastPruned ?? sinceRevision ?? 0, record.revision)
      const items = new Set()
      let truncated = false
      const add = text => {
        if (typeof text !== "string" || !text.trim()) return
        const item = text.trim().slice(0, 240)
        items.delete(item)
        items.add(item)
        if (items.size > deltaLimit) {
          items.delete(items.values().next().value)
          truncated = true
        }
      }
      let previous = []
      for (const [index, item] of records.entries()) {
        const members = JSON.parse(item.members)
        if (index > 0 || (!missingHistory && sinceRevision === null)) recordChanges(id, previous, members, add)
        previous = members
      }
      return {
        ...makeRow(record, JSON.parse(record.members), now),
        latestRevision: latest?.revision ?? sql.latest.get(id).revision,
        delta: {
          ...(sinceRevision !== null ? { sinceRevision } : {}),
          items: [...items],
          incomplete: missingHistory || truncated,
          ...(missingHistory ? { availableFrom: records[0].recorded_at } : {}),
        },
      }
    })
  }

  function act({ id, revision, type, now = Date.now(), until }) {
    if (type === "snooze" && (!Number.isSafeInteger(until) || until <= now)) {
      throw new RangeError("Snooze must end in the future")
    }
    return transaction(() => {
      prune(now)
      if (type === "review") return sql.review.run(id, revision).changes > 0
      if (type === "dismiss") return sql.dismiss.run(id, revision).changes > 0
      if (type === "snooze") return sql.snooze.run(until, id, revision).changes > 0
      throw new RangeError(`Unknown inbox action: ${type}`)
    })
  }

  return {
    observe,
    remove,
    overview,
    preview,
    act,
    listSessions,
    claim: (owner, now, ttl) => sql.claim.run(owner, now + ttl, now).changes > 0,
    release: owner => sql.release.run(owner).changes > 0,
    close: () => db.close(),
  }
}

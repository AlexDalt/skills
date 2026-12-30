import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { openInbox } from "../src/inbox.mjs"
import { normalise, reconcile } from "../src/observer.mjs"

const time = 1_800_000_000_000
const session = (id, extra = {}) => ({
  id, project: "Billing", projectID: "billing", directory: "/billing",
  title: id, at: time, state: "working", ...extra,
})
const setup = () => join(mkdtempSync(join(process.env.CATCHUP_TEST_TMP ?? tmpdir(), "catchup-inbox-")), "state.sqlite")
const query = { mode: "changed", now: time }

test("moving a child reports its departure without resolving its request", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("parent-a"))
  inbox.observe(session("parent-b"))
  const child = session("child", { parentID: "parent-a", state: "input", requests: [{ id: "pending", kind: "form" }] })
  inbox.observe(child)
  const first = inbox.preview("parent-a", undefined, time)
  inbox.act({ id: first.id, revision: first.revision, type: "review", now: time })
  inbox.observe({ ...child, parentID: "parent-b", observedAt: time + 1 })
  const left = inbox.preview("parent-a", undefined, time + 1)
  const joined = inbox.preview("parent-b", undefined, time + 1)
  assert.match(left.delta.items.join(" "), /child.*left|child.*removed|no longer/i)
  assert.doesNotMatch(left.delta.items.join(" "), /resolved/i)
  assert.equal(inbox.preview("parent-a", first.revision, time + 1).requests[0].id, "pending")
  assert.equal(joined.requests[0].id, "pending")
  inbox.close()
})

test("preview reports material changes since the last review without changing the displayed revision", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("task", { state: "blocked", outcome: "Deploy blocked", observedAt: time }))
  const [first] = inbox.overview(query).rows
  inbox.act({ id: first.id, revision: first.revision, type: "review", now: time })
  inbox.observe(session("task", { state: "working", outcome: "Retry started", observedAt: time + 1 }))
  inbox.observe(session("task", { state: "review", outcome: "Retry succeeded", observedAt: time + 2 }))
  const frozen = inbox.preview(first.id, first.revision, time + 2)
  assert.equal(frozen.outcome, "Deploy blocked")
  assert.ok(frozen.latestRevision > frozen.revision)
  assert.deepEqual(frozen.delta.items, [])
  const current = inbox.preview(first.id, undefined, time + 2)
  assert.equal(current.delta.sinceRevision, first.revision)
  assert.match(current.delta.items.join(" "), /Retry succeeded/)
  assert.doesNotMatch(current.delta.items.join(" "), /Deploy blocked/)
  const pruned = inbox.preview(first.id, undefined, time + 32 * 86_400_000)
  assert.equal(pruned.delta.incomplete, true)
  assert.ok(pruned.delta.availableFrom > time)
  inbox.close()
})

test("a distinct settled result is new even with the same excerpt or without prose", () => {
  for (const factsOnly of [false, true]) {
    const inbox = openInbox(setup())
    const native = { id: "task", projectID: "billing", time: { created: time, idle: time }, outcome: "succeeded" }
    const row = id => normalise(native, { messages: [{
      id, type: "assistant", time: { completed: time }, content: [{ type: "text", text: "Same prefix ".repeat(30) + id }],
    }] }, { now: time, factsOnly })
    inbox.observe(row("first"))
    const [first] = inbox.overview(query).rows
    inbox.act({ id: first.id, revision: first.revision, type: "review", now: time })
    inbox.observe(row("second"))
    assert.ok(inbox.overview(query).rows[0].revision > first.revision)
    inbox.close()
  }
})

test("stricter privacy applies to cached parent history even when source listing fails", async () => {
  const inbox = openInbox(setup())
  inbox.observe(session("parent", { projectID: "public" }))
  inbox.observe(session("child", { parentID: "parent", reply: "private-cached-excerpt" }))
  await reconcile({ session: { list: async () => { throw Error("Unavailable") } } },
    inbox, { now: time + 1, settings: { structuredOnlyProjects: ["billing"] } })
  assert.doesNotMatch(JSON.stringify(inbox.overview(query)), /private-cached-excerpt/)
  assert.doesNotMatch(JSON.stringify(inbox.preview("parent", undefined, time + 1)), /private-cached-excerpt/)
  inbox.close()
})

test("a changed final reply advances the revision and the old preview stays frozen", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("stripe", { state: "review", reply: "First result" }))
  const [first] = inbox.overview(query).rows
  inbox.act({ id: first.id, revision: first.revision, type: "review", now: time })
  inbox.observe(session("stripe", { state: "review", reply: "Different result", at: time + 1 }))
  const [second] = inbox.overview(query).rows
  assert.ok(second.revision > first.revision)
  assert.equal(second.reviewed, false)
  assert.equal(inbox.preview(first.id, first.revision, time).reply, "First result")
  inbox.close()
})

test("a structured-only snapshot scrubs older excerpts from all parent revisions after reopening", () => {
  const file = setup()
  let inbox = openInbox(file)
  inbox.observe(session("parent"))
  inbox.observe(session("child", { parentID: "parent", reply: "old-private-excerpt" }))
  inbox.observe(session("child", { parentID: "parent", title: "Session", structuredOnly: true, at: time + 1 }))
  inbox.close()
  inbox = openInbox(file)
  assert.doesNotMatch(JSON.stringify(inbox.preview("parent", undefined, time + 2)), /old-private-excerpt/)
  inbox.close()
})

test("initial reconciliation distinguishes an old settled turn from an old open form", () => {
  const inbox = openInbox(setup())
  const native = id => ({
    id, projectID: "billing", title: id, outcome: "succeeded",
    time: { created: time - 2, updated: time - 1, idle: time - 1 }, location: { directory: "/billing" },
  })
  const messages = [{ type: "assistant", content: [{ type: "text", text: "Historical result" }] }]
  inbox.observe(normalise(native("old"), { messages }, { now: time, baselineAt: time }))
  inbox.observe(normalise(native("form"), { messages, forms: [{ id: "form1" }] }, { now: time, baselineAt: time }))
  assert.deepEqual(inbox.overview(query).rows.map(row => row.id), ["form"])
  assert.equal(inbox.overview({ ...query, mode: "all" }).rows.length, 2)
  inbox.close()
})

test("review acknowledges only the displayed revision and survives reopening", () => {
  const file = setup()
  let inbox = openInbox(file)
  inbox.observe(session("stripe"))
  inbox.observe(session("refund"))
  const displayed = inbox.overview(query).rows.find(row => row.id === "stripe")
  inbox.observe(session("stripe", { state: "blocked", outcome: "Deployment failed", at: time + 1 }))
  inbox.act({ id: "stripe", revision: displayed.revision, type: "review", now: time + 2 })
  inbox.close()
  inbox = openInbox(file)
  const rows = inbox.overview(query).rows
  assert.equal(rows.find(row => row.id === "stripe").outcome, "Deployment failed")
  assert.equal(rows.find(row => row.id === "stripe").reviewed, false)
  assert.equal(rows.find(row => row.id === "refund").reviewed, false)
  inbox.close()
})

test("reviewed unresolved items stay visible and filters count hidden attention", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("stripe", { state: "input", requests: [{ id: "req", kind: "permission" }] }))
  const [row] = inbox.overview(query).rows
  inbox.act({ id: row.id, revision: row.revision, type: "review", now: time })
  assert.equal(inbox.overview(query).rows[0].reviewed, true)
  const filtered = inbox.overview({ ...query, from: time + 1 })
  assert.equal(filtered.rows.length, 0)
  assert.equal(filtered.hiddenAttention, 1)
  inbox.close()
})

test("a reviewed paused task is not presented again unless it changes", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("paused", { state: "paused" }))
  const [row] = inbox.overview(query).rows
  inbox.act({ id: row.id, revision: row.revision, type: "review", now: time })
  assert.equal(inbox.overview(query).rows.length, 0)
  assert.equal(inbox.overview({ ...query, mode: "all" }).rows[0].reviewed, true)
  inbox.close()
})

test("baseline completion is not news and routine progress does not create a revision", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("old", { state: "complete", baseline: true }))
  assert.equal(inbox.overview(query).rows.length, 0)
  assert.equal(inbox.overview({ ...query, mode: "all" }).rows.length, 1)
  inbox.observe(session("working"))
  const [row] = inbox.overview(query).rows
  inbox.observe(session("working", { at: time + 60 }))
  assert.equal(inbox.overview(query).rows[0].revision, row.revision)
  inbox.close()
})

test("snoozing an open request wakes only on new urgent evidence", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("parent"))
  inbox.observe(session("child", { parentID: "parent", state: "input", requests: [{ id: "one", kind: "permission" }] }))
  const [row] = inbox.overview(query).rows
  assert.equal(row.id, "parent")
  assert.equal(row.requests[0].sessionID, "child")
  inbox.act({ id: row.id, revision: row.revision, type: "snooze", now: time, until: time + 1000 })
  assert.equal(inbox.overview(query).rows.length, 0)
  inbox.observe(session("child", { parentID: "parent", state: "input", at: time + 1, requests: [{ id: "one", kind: "permission" }] }))
  assert.equal(inbox.overview(query).rows.length, 0)
  inbox.observe(session("child", { parentID: "parent", state: "input", at: time + 2, requests: [{ id: "two", kind: "form" }] }))
  assert.equal(inbox.overview(query).rows[0].requests[0].id, "two")
  inbox.close()
})

test("purging an excluded child removes it from current and historical parent evidence", () => {
  const inbox = openInbox(setup())
  inbox.observe(session("parent"))
  inbox.observe(session("child", { parentID: "parent", state: "blocked", outcome: "Private incident" }))
  const [row] = inbox.overview(query).rows
  inbox.remove("child", time)
  assert.doesNotMatch(JSON.stringify(inbox.preview("parent", undefined, time)), /Private incident/)
  assert.doesNotMatch(JSON.stringify(inbox.preview("parent", row.revision, time)), /Private incident/)
  inbox.close()
})

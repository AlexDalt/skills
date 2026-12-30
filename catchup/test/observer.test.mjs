import assert from "node:assert/strict"
import { test } from "node:test"
import { normalise, startObserver } from "../src/observer.mjs"

const now = 1_800_000_000_000
const native = {
  id: "session", projectID: "billing", title: "Deploy staging", outcome: "succeeded",
  location: { directory: "/billing" }, time: { created: now - 10, updated: now, idle: now },
}
const user = { id: "goal", type: "user", text: "Deploy this to staging." }
const reply = { id: "reply", type: "assistant", time: { completed: now }, content: [{ type: "text", text: "Implementation is ready." }] }
const idle = { type: "idle", outcome: "succeeded" }
const options = { now, baselineAt: now - 20, factsOnly: false }
const toolCheck = (command = "npm test", workdir = "/billing") => ({
  type: "assistant", content: [{ type: "tool", name: "bash", executed: true,
    state: { status: "completed", input: { command, workdir }, metadata: { exit: 0 } } }],
})

test("a requested test run completes only when the requested command was observed passing", () => {
  const messages = [
    { ...user, text: "Run npm test." },
    toolCheck(),
    reply, idle,
  ]
  assert.equal(normalise(native, { messages }, options).state, "complete")
  assert.notEqual(normalise(native, { messages: [messages[0], reply, idle] }, options).state, "complete")
  assert.notEqual(normalise(native, { messages: [messages[0], toolCheck("npm test -- one"), reply, idle] }, options).state, "complete")
  assert.notEqual(normalise(native, { messages: [{ ...messages[0], text: "Run npm test and deploy to staging." }, ...messages.slice(1)] }, options).state, "complete")
  assert.equal(normalise(native, { messages }, { ...options, factsOnly: true }).state, "complete")
  assert.equal(normalise(native, { messages }, {
    ...options, background: [{ status: "running" }],
  }).state, "working")
  assert.notEqual(normalise(native, { messages: [messages[0], toolCheck("npm test", "/billing-other"), reply, idle] }, options).state, "complete")
  assert.notEqual(normalise(native, { messages: [messages[0], {
    type: "shell", command: "npm test", exit: 0, status: "completed",
  }, reply, idle] }, options).state, "complete")
})

test("absent follow-up sources do not prove that a qualifying turn is complete", async () => {
  const { collectSnapshot } = await import("../src/observer.mjs")
  const messages = [{ ...user, text: "Run npm test." }, toolCheck(), reply, idle]
  const empty = async () => ({ data: [] })
  const base = {
    session: { context: async () => ({ data: messages }), form: { list: empty } },
    permission: { list: empty },
  }
  assert.equal((await collectSnapshot(base, native, options)).state, "review")
  assert.equal((await collectSnapshot({
    ...base, session: { ...base.session, inbox: { list: empty } }, experimental: { job: { list: empty } },
  }, native, options)).state, "complete")
})

test("an interrupted turn stays visible as blocked and never promotes a prior reply", () => {
  const row = normalise({ ...native, outcome: "interrupted" }, {
    messages: [user, reply, { ...idle, outcome: "interrupted" }],
  }, options)
  assert.equal(row.state, "blocked")
  assert.match(row.outcome, /interrupted/i)
})

test("a dirty session is reconciled directly without relisting or reading an unchanged transcript", async () => {
  const { reconcile } = await import("../src/observer.mjs")
  const reads = []
  const old = normalise(native, { messages: [user, reply, idle] }, options)
  const ctx = {
    session: {
      list: async () => { throw Error("Unexpected full scan") },
      get: async ({ sessionID }) => { reads.push(sessionID); return { data: native } },
      context: async () => { reads.push("transcript"); return { data: [] } },
      form: { list: async () => ({ data: [{ id: "new-form" }] }) },
    },
    permission: { list: async () => ({ data: [] }) },
  }
  const observed = []
  const result = await reconcile(ctx, {
    listSessions: () => [old], observe: row => observed.push(row),
  }, { now, partial: true, dirty: new Set([native.id]) })
  assert.deepEqual(reads, [native.id])
  assert.equal(observed[0].state, "input")
  assert.equal(result.coverage, "complete")
})

test("structured input wins even without a final response", () => {
  const row = normalise(native, {
    messages: [user], permissions: [{ id: "perm", action: "external_directory" }], forms: [{ id: "form" }],
  }, options)
  assert.equal(row.state, "input")
  assert.deepEqual(row.requests.map(request => request.kind).sort(), ["form", "permission"])
})

test("execution success is not deployment success, and a later edit makes a check stale", () => {
  const row = normalise(native, {
    messages: [user, { type: "shell", id: "check", command: "npm test", exit: 0, status: "completed" },
      { type: "assistant", id: "edit", content: [{ type: "tool", id: "one", name: "edit", state: { status: "completed", input: { filePath: "src/index.ts" } } }] },
      reply, idle],
  }, options)
  assert.equal(row.state, "review")
  assert.match(JSON.stringify(row.checks), /before|stale|later edit/i)
})

test("untrusted excerpts do not retain obvious secrets or terminal control codes", () => {
  const row = normalise(native, {
    messages: [{ ...user, text: "Deploy with api_key=abcdefghijklmnop" },
      { ...reply, content: [{ type: "text", text: "Bearer abcdefghijklmnop \u001b[2J" }] }, idle],
  }, options)
  assert.doesNotMatch(JSON.stringify(row), /abcdefghijklmnop|\\u001b/)
})

test("reconciliation reads every page and recovers a live permission without an event", async () => {
  const saved = new Map()
  const inbox = {
    claim: () => true, release() {}, listSessions: () => [...saved.values()],
    observe: row => saved.set(row.id, row), remove: id => saved.delete(id),
  }
  const second = { ...native, id: "second", projectID: "other", location: { directory: "/other" } }
  const context = {
    options: {}, location: { directory: "/billing" },
    event: { async *subscribe() {} },
    session: {
      list: async input => input.cursor ? { data: [second], cursor: {} } : { data: [native], cursor: { next: "second" } },
      get: async ({ sessionID }) => sessionID === "second" ? second : native,
      context: async () => ({ data: [user] }),
      form: { list: async () => ({ data: [] }) },
    },
    permission: { list: async ({ sessionID }) => ({ data: sessionID === "second" ? [{ id: "p", action: "edit" }] : [] }) },
  }
  const observer = startObserver(context, inbox, { now: () => now, baselineAt: now, interval: 60_000 })
  try {
    await observer.refresh()
    assert.equal(saved.size, 2)
    assert.equal(saved.get("second").state, "input")
  } finally {
    await observer.stop()
  }
})

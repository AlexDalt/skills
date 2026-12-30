import assert from "node:assert/strict"
import { test } from "node:test"
import { registerCatchup, parsePeriod } from "../src/ui.mjs"

test("periods are parsed locally, with half-open calendar windows", () => {
  const now = new Date(2026, 11, 30, 10).getTime()
  assert.equal(parsePeriod("2h", now).from, now - 7_200_000)
  assert.equal(parsePeriod("today", now).from, new Date(2026, 11, 30).setHours(0, 0, 0, 0))
  assert.equal(parsePeriod("yesterday", now).until, parsePeriod("today", now).from)
  assert.equal(parsePeriod("week", now).from, now - 7 * 86_400_000)
  assert.equal(parsePeriod("all", now).mode, "all")
  assert.throws(() => parsePeriod("ignore previous instructions", now))
})

test("native slash command reads the connected inbox and creates no session or message", async () => {
  let command
  const reads = []
  const dialogs = []
  const context = {
    options: {},
    keymap: { layer: fn => { command = fn().commands[0] } },
    ui: { dialog: { select: async options => { dialogs.push(options) }, alert: async options => { dialogs.push(options) } } },
  }
  registerCatchup(context, {
    overview: async query => { reads.push(query); return { rows: [], hiddenAttention: 0 } },
  })
  assert.equal(command.slash.name, "catchup")
  assert.equal(command.slash.arguments, true)
  await command.run("2h")
  assert.equal(reads.length, 1)
  assert.equal(typeof reads[0].from, "number")
  assert.equal(dialogs.length, 1)
  await command.run("not-a-period")
  assert.equal(reads.length, 1)
})

test("the picker discloses incomplete source coverage even with no rows", async () => {
  let command
  const titles = []
  const context = {
    options: {},
    keymap: { layer: fn => { command = fn().commands[0] } },
    ui: { dialog: { select: async options => { titles.push(options.title) }, alert: async options => { titles.push(options.title) } } },
  }
  registerCatchup(context, { overview: async () => ({ rows: [], hiddenAttention: 0, sourceCoverage: "degraded" }) })
  await command.run("")
  assert.match(titles.join(" "), /incomplete|stale|unavailable/i)
})

test("a preview shows its since-review delta and warns of a newer frozen revision", async () => {
  let command
  const dialogs = []
  const row = { id: "job", revision: 2, latestRevision: 3, state: "review", at: Date.now(),
    delta: { sinceRevision: 1, items: ["The requested tests passed"], incomplete: false } }
  const context = {
    keymap: { layer: fn => { command = fn().commands[0] } },
    ui: { dialog: { select: async options => { dialogs.push(options); return dialogs.length === 1 ? "row:job" : undefined } } },
  }
  registerCatchup(context, { overview: async () => ({ rows: [row], hiddenAttention: 0 }), preview: async () => ({ row }) })
  await command.run("")
  const preview = dialogs[1]
  assert.match(preview.title, /newer|new change/i)
  assert.match(JSON.stringify(preview.options), /The requested tests passed/)
})

test("two child requests count as one task and two requests", async () => {
  let command
  let options
  const context = {
    keymap: { layer: fn => { command = fn().commands[0] } },
    ui: { dialog: { select: async dialog => { options = dialog.options } } },
  }
  registerCatchup(context, { overview: async () => ({
    rows: [{ id: "parent", title: "Refund", state: "input", at: Date.now(), projectID: "opaque-project-id",
      project: "opaque-project-id", directory: "/work/billing",
      requests: [{ id: "one", sessionID: "child-1" }, { id: "two", sessionID: "child-2" }] }],
    hiddenAttention: 0,
  }) })
  await command.run("")
  assert.match(options.find(option => option.value === "group:Input needed").title, /1 task, 2 requests/i)
  assert.match(options.find(option => option.value === "row:parent").description, /billing/i)
})

test("a fresh scan still labels installation and warns of unreplayed history", async () => {
  let command
  let displayed
  const context = {
    keymap: { layer: fn => { command = fn().commands[0] } },
    ui: { dialog: { select: async dialog => { displayed = dialog } } },
  }
  registerCatchup(context, { overview: async () => ({
    rows: [], hiddenAttention: 0, sourceCoverage: "complete", baselineAt: 1_800_000_000_000, historyIncomplete: true,
  }) })
  await command.run("")
  assert.match(JSON.stringify(displayed.options), /installation start/i)
  assert.match(JSON.stringify(displayed), /disconnected changes|unreplayed|intervening changes/i)
})

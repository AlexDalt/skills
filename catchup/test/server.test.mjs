import assert from "node:assert/strict"
import { test } from "node:test"
import { createHandlers } from "../src/handlers.mjs"

test("RPC passes the exact displayed revision without trusting a client clock", async () => {
  const actions = []
  const handlers = createHandlers({
    overview() { return { rows: [], hiddenAttention: 0 } },
    preview() { return undefined },
    act(input) { actions.push(input); return true },
  }, () => 9000)
  assert.deepEqual(await handlers.preview({ id: "task", revision: 2, now: 5 }), { row: null })
  const result = await handlers.act({ id: "task", revision: 2, type: "snooze", now: 10, until: 1010 })
  assert.equal(result.ok, true)
  assert.equal(actions[0].revision, 2)
  assert.equal(actions[0].now, 9000)
  assert.equal(actions[0].until, 10000)
})

test("RPC results omit absent properties before OpenCode validates JSON", async () => {
  const row = { id: "task", reply: undefined, members: [{ goal: undefined }] }
  const handlers = createHandlers({
    overview: () => ({ rows: [row], hiddenAttention: 0 }),
    preview: () => row,
  })
  assert.deepEqual((await handlers.overview({ mode: "all" })).rows, [{ id: "task", members: [{}] }])
  assert.deepEqual((await handlers.preview({ id: "task", revision: 1 })).row, { id: "task", members: [{}] })
})

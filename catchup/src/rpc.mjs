import { Rpc } from "@opencode/plugin"

const object = (properties, required) => ({ type: "object", properties, required, additionalProperties: false })
const text = { type: "string", minLength: 1, maxLength: 4096 }
const time = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const revision = { ...time, minimum: 1 }
const row = { type: "object", additionalProperties: true }

export const Catchup = Rpc.define({
  id: "catchup.v1",
  methods: {
    overview: {
      input: object({
        mode: { enum: ["changed", "all"] }, now: time, from: time, until: time, projectID: text,
        state: { enum: ["input", "blocked", "review", "working", "complete", "paused"] },
      }, ["mode"]),
      output: {
        type: "object", required: ["rows", "hiddenAttention"], additionalProperties: true,
        properties: { rows: { type: "array", items: row }, hiddenAttention: time },
      },
    },
    preview: {
      input: object({ id: text, revision, now: time }, ["id", "revision"]),
      output: object({ row: { anyOf: [row, { type: "null" }] } }, ["row"]),
    },
    act: {
      input: object({ id: text, revision, type: { enum: ["review", "dismiss", "snooze"] }, now: time, until: time },
        ["id", "revision", "type", "now"]),
      output: object({ ok: { type: "boolean" } }, ["ok"]),
    },
  },
  events: {},
})

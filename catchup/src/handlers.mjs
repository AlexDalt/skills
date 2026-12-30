const maxSnooze = 30 * 86_400_000
const jsonValue = value => JSON.parse(JSON.stringify(value))

export function createHandlers(inbox, clock = Date.now, status = () => ({})) {
  return {
    async overview(input) {
      return jsonValue({ ...inbox.overview({ ...input, now: clock() }), ...status() })
    },
    async preview({ id, revision }) {
      return jsonValue({ row: inbox.preview(id, revision, clock()) ?? null })
    },
    async act({ id, revision, type, now, until }) {
      const timestamp = clock()
      const duration = until - now
      if (type === "snooze" && !(duration > 0 && duration <= maxSnooze)) return { ok: false }
      const result = inbox.act({
        id, revision, type, now: timestamp,
        ...(type === "snooze" ? { until: timestamp + duration } : {}),
      })
      return { ok: typeof result === "object" && result !== null ? !!result.ok : result !== false }
    },
  }
}

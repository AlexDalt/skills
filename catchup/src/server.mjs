import { Plugin } from "@opencode/plugin"
import { createHandlers } from "./handlers.mjs"
import { openInbox } from "./inbox.mjs"
import { applyCachedPrivacy, startObserver } from "./observer.mjs"
import { Catchup } from "./rpc.mjs"
import { indexPath } from "./storage.mjs"

export default Plugin.define({
  id: "catchup.server",
  async setup(context) {
    const inbox = openInbox(indexPath())
    let observer
    let registration
    try {
      await applyCachedPrivacy(inbox, context.options ?? {}, Date.now())
      const stored = await context.storage.get("baseline")
      const baselineAt = typeof stored === "number" ? stored : Date.now()
      if (stored !== baselineAt) await context.storage.set("baseline", baselineAt)
      observer = startObserver(context, inbox, { baselineAt })
      registration = await context.rpc.register(Catchup, createHandlers(inbox, Date.now, () => ({
        baselineAt,
        sourceCoverage: observer.coverage,
        historyIncomplete: typeof stored === "number" || observer.eventHistory !== "live",
        ...(observer.lastSuccessfulScan === undefined ? {} : { lastSuccessfulScan: observer.lastSuccessfulScan }),
      })))
    } catch (error) {
      await observer?.stop()
      inbox.close()
      throw error
    }
    return async () => {
      try {
        await registration.dispose()
      } finally {
        try {
          await observer.stop()
        } finally {
          inbox.close()
        }
      }
    }
  },
})

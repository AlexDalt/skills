import { Plugin } from "@opencode/plugin/tui"
import { Catchup } from "./rpc.mjs"
import { registerCatchup } from "./ui.mjs"

export default Plugin.define({
  id: "catchup.tui",
  setup(context) {
    return registerCatchup(context, context.client.rpc(Catchup))
  },
})

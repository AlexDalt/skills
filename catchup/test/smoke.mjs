import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"

const binary = process.env.CATCHUP_OPENCODE ?? "opencode"
const root = await mkdtemp(join(process.env.CATCHUP_TEST_TMP ?? "/tmp/opencode", "catchup-smoke-"))
const config = join(root, "config", "opencode")
const first = join(root, "first")
const second = join(root, "second")
await mkdir(config, { recursive: true })
const git = (...args) => execFileSync("git", args, {
  encoding: "utf8",
  env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
})
git("init", "-q", first)
git("-C", first, "worktree", "add", "--orphan", "-b", "linked", second)
assert.equal(git("-C", first, "rev-parse", "--path-format=absolute", "--git-common-dir").trim(),
  git("-C", second, "rev-parse", "--path-format=absolute", "--git-common-dir").trim())
await writeFile(join(config, "opencode.json"), JSON.stringify({
  plugins: [{ package: fileURLToPath(new URL("../", import.meta.url)) }],
}))
const socket = createServer()
socket.listen(0, "127.0.0.1")
await once(socket, "listening")
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))
const url = `http://127.0.0.1:${port}`
const env = {
  PATH: process.env.PATH,
  HOME: root,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_DATA_HOME: join(root, "data"),
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_STATE_HOME: join(root, "state"),
  OPENCODE_SERVER_PASSWORD: "catchup-local-fixture",
  TERM: "xterm-256color",
}
let child
let log

async function request(path, method = "GET", data) {
  const response = await fetch(url + path, {
    method,
    signal: AbortSignal.timeout(2000),
    headers: {
      authorization: `Basic ${Buffer.from("opencode:catchup-local-fixture").toString("base64")}`,
      ...(data === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  })
  const body = await response.text()
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${body}`)
  return body ? JSON.parse(body) : undefined
}

async function eventually(callback) {
  const until = Date.now() + 18_000
  let error
  while (Date.now() < until) {
    try { return await callback() } catch (caught) { error = caught }
    await delay(125)
  }
  throw error
}

async function start() {
  log = ""
  child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: first,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.on("error", error => { log += String(error) })
  child.stdout.on("data", chunk => { log += chunk })
  child.stderr.on("data", chunk => { log += chunk })
  await eventually(() => request("/api/info"))
}

async function stop(processToStop = child) {
  if (!processToStop || processToStop.exitCode !== null || processToStop.signalCode !== null) return
  const exit = once(processToStop, "exit")
  processToStop.kill("SIGTERM")
  const timer = setTimeout(() => processToStop.kill("SIGKILL"), 3000)
  try { await exit } finally { clearTimeout(timer) }
}

async function checkTui(targetID) {
  let output = ""
  const tui = spawn("script", ["-qefc", 'stty rows 45 cols 132; exec "$CATCHUP_BIN" --server "$CATCHUP_URL"', "/dev/null"], {
    cwd: first,
    env: {
      ...env, CATCHUP_BIN: binary, CATCHUP_URL: url, XDG_CONFIG_HOME: join(root, "client-config"),
      ...(process.env.CATCHUP_TUI_TMPDIR ? { TMPDIR: process.env.CATCHUP_TUI_TMPDIR } : {}),
    },
  })
  let spawnError
  tui.on("error", error => { spawnError = error })
  tui.stdin.on("error", error => { spawnError ??= error })
  tui.stdout.on("data", chunk => { output += chunk })
  tui.stderr.on("data", chunk => { output += chunk })
  const text = () => output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
  const enter = async value => {
    if (value) {
      tui.stdin.write(value)
      await delay(350)
    }
    tui.stdin.write("\r")
  }
  try {
    await eventually(() => {
      if (spawnError) throw spawnError
      assert.match(text(), /opencode|Ask anything/i)
    })
    await delay(1000)
    const enteredAt = Date.now()
    tui.stdin.write("/catchup 2h")
    await delay(250)
    tui.stdin.write("\r")
    await eventually(() => {
      assert.match(text(), /Catchup: 2h/)
      assert.match(text(), /Second smoke task/)
    })
    const elapsed = Date.now() - enteredAt
    assert.ok(elapsed < 30_000)
    await enter("Second smoke task")
    await eventually(() => assert.match(text().slice(-6500), /Catchup: revision|frozen/i))
    await enter("Open parent session")
    await eventually(() => assert.match(text().slice(-6500), /Open session in the native picker/))
    assert.ok(text().includes(second))
    await enter()
    await eventually(() => assert.match(text(), /Search sessions|directory sessions|project sessions/i))
    await enter(targetID)
    await eventually(() => assert.match(text(), /Choose second/))
    console.log(`Catchup remote TUI passed: /catchup 2h displayed the 30-session fixture in ${elapsed} ms and opened the linked-worktree session via the native picker`)
  } finally {
    await stop(tui)
  }
}

const rpc = async (method, input, directory) => {
  const query = directory ? `?${new URLSearchParams({ "location[directory]": directory })}` : ""
  return (await request(`/api/rpc/catchup.v1/${method}${query}`, "POST", { input })).output
}
const overview = directory => rpc("overview", { mode: "changed", now: Date.now() }, directory)

try {
  await start()
  await eventually(() => overview())
  const create = async (directory, title) =>
    (await request("/api/session", "POST", { title, location: { directory } })).data
  const one = await create(first, "First smoke task")
  const two = await create(second, "Second smoke task")
  const size = process.env.CATCHUP_SMOKE_TUI === "1" ? 30 : 2
  const expectedIDs = [one.id, two.id]
  for (let n = 2; n < size; n++) expectedIDs.push((await create(n % 2 ? first : second, `Routine task ${n + 1}`)).id)
  const form = async (session, key) => request(`/api/session/${session.id}/form`, "POST", {
    title: `Choose ${key}`, fields: [{ key, type: "string", required: true }],
  })
  await form(one, "first")
  const twoForm = (await form(two, "second")).data
  const old = await eventually(async () => {
    const result = await overview(second)
    assert.ok(result.rows.some(row => row.id === two.id && row.state === "input"))
    const row = result.rows.find(row => row.id === one.id && row.state === "input")
    assert.ok(row)
    return row
  })
  await form(one, "new")
  await eventually(async () => {
    const row = (await overview()).rows.find(row => row.id === one.id)
    assert.ok(row.revision > old.revision)
  })
  assert.equal((await rpc("act", { id: one.id, revision: old.revision, type: "review", now: Date.now() })).ok, true)
  if (process.env.CATCHUP_SMOKE_TUI === "1") {
    await eventually(async () => {
      const { rows } = await rpc("overview", { mode: "all", now: Date.now() })
      assert.deepEqual(rows.map(row => row.id).sort(), expectedIDs.sort())
    })
    await checkTui(two.id)
  }
  await request(`/api/session/${two.id}/form/${twoForm.id}/reply`, "POST", { answer: { second: "chosen" } })
  await eventually(async () => {
    const row = (await overview()).rows.find(row => row.id === two.id)
    assert.ok(row)
    assert.equal(row.requests.length, 0)
    assert.equal(row.reviewed, false)
  })
  await stop()
  await start()
  await eventually(async () => {
    const snapshot = await rpc("preview", { id: one.id, revision: old.revision, now: Date.now() })
    assert.equal(snapshot.row?.reviewed, true)
    const { rows } = await overview()
    assert.equal(rows.find(row => row.id === one.id)?.reviewed, false)
    assert.equal(rows.find(row => row.id === two.id)?.reviewed, false)
  })
  assert.equal((await request("/api/session")).data.length, size)
  assert.equal((await request(`/api/session/${one.id}/message`)).data.length, 0)
  console.log("Catchup smoke passed: linked Git worktrees, remote form reply, revision race, restart and no new messages")
} catch (error) {
  console.error(log.replace(/server password [^\n]*/g, "server password [redacted]"))
  throw error
} finally {
  await stop()
  await rm(root, { recursive: true, force: true })
}

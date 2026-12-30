import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { indexPath } from "../src/storage.mjs"

test("the index requires a private directory outside worktrees and refuses symlinked data", t => {
  const root = mkdtempSync(join(process.env.CATCHUP_TEST_TMP ?? "/tmp/opencode", "catchup-storage-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, "profile")
  const shared = join(profile, "opencode", "catchup")
  mkdirSync(shared, { recursive: true, mode: 0o755 })
  assert.throws(() => indexPath(profile), /private/)
  const outside = join(root, "outside")
  assert.equal(indexPath(outside), join(outside, "opencode", "catchup", "inbox.sqlite"))
  symlinkSync(join(root, "foreign.sqlite"), indexPath(outside))
  assert.throws(() => indexPath(outside), /symlink|regular file/)
  const repo = join(root, "repo")
  mkdirSync(join(repo, ".git"), { recursive: true })
  assert.throws(() => indexPath(join(repo, "data")), /worktree/)
  const routed = join(root, "routed")
  mkdirSync(join(routed, "opencode"), { recursive: true })
  symlinkSync(shared, join(routed, "opencode", "catchup"))
  assert.throws(() => indexPath(routed), /symlink|private/)
  const nested = join(root, "nested")
  const target = join(nested, "opencode", "catchup")
  mkdirSync(target, { recursive: true, mode: 0o700 })
  writeFileSync(join(target, ".git"), "gitdir: /fixture\n")
  assert.throws(() => indexPath(nested), /worktree/)
  assert.equal(existsSync(join(target, "inbox.sqlite")), false)
})

import { lstatSync, mkdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"

function entry(path) {
  try { return lstatSync(path) } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
}

function outsideWorktree(path) {
  for (let current = path; ; current = dirname(current)) {
    if (entry(join(current, ".git"))) throw new Error("Catchup cannot store its index in a worktree")
    if (dirname(current) === current) break
  }
}

export function indexPath(dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")) {
  if (!isAbsolute(dataHome)) throw new Error("Catchup requires an absolute server data directory")
  outsideWorktree(dataHome)
  const parent = join(dataHome, "opencode")
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  outsideWorktree(realpathSync(parent))
  const directory = join(parent, "catchup")
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = lstatSync(directory)
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error("Catchup requires a private index directory, not a symlink")
  }
  outsideWorktree(realpathSync(directory))
  const file = join(directory, "inbox.sqlite")
  for (const path of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) {
    const stat = entry(path)
    if (stat && (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()))) {
      throw new Error("Catchup index entries must be owned regular files, not symlinks")
    }
  }
  return file
}

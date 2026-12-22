import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { PATH } from './members.mjs'
import { RESULT } from './room.mjs'

const APP = '/Applications/Orca.app/Contents/Resources/bin/orca'
export async function orca(args) {
  const { stdout } = await promisify(execFile)(existsSync(APP) ? APP : 'orca', args, { env: { ...process.env, PATH }, timeout: 60_000, maxBuffer: 8 << 20 })
    .catch((error) => { throw new Error((error.stdout || error.stderr || error.message).toString().trim().slice(0, 500)) })
  const out = JSON.parse(stdout)
  if (out.ok === false) throw new Error(out.error?.message || out.error?.code || 'orca が失敗しました')
  return out.result
}
export const openResult = (room, focus) => orca(['tab', 'create', '--url', pathToFileURL(join(room.dir, RESULT)).href,
  ...(room.worktree ? ['--worktree', room.worktree] : []), ...(focus ? ['--focus'] : []), '--json'])

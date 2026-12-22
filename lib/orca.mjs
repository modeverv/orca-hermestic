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
// 開いたままの成果物があれば、タブを増やさず、新しい中身に読み直す。
export async function openResult(room, focus) {
  const url = pathToFileURL(join(room.dir, RESULT)).href
  const place = room.worktree ? ['--worktree', room.worktree] : [], front = focus ? ['--focus'] : []
  try {
    const { tabs } = await orca(['tab', 'list', ...place, '--json'])
    const page = tabs.find((tab) => tab.url === url)?.browserPageId
    if (page) {
      await orca(['reload', '--page', page, ...place, '--json'])
      return await orca(['tab', 'switch', '--page', page, ...place, ...front, '--json'])
    }
  } catch {} // 読み直せなければ、新しく開く
  return orca(['tab', 'create', '--url', url, ...place, ...front, '--json'])
}

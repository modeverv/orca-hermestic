// 部屋の記録。会話は log.jsonl への追記だけで残し、行番号を seq とする。
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const HOME = process.env.HERMESTIC_HOME || join(homedir(), '.hermestic')
export const RESULT = 'result.html'
const INDEX = join(HOME, 'rooms.jsonl')

const parseLines = (file) => {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)] } catch { return [] }
  })
}
const writeJson = (file, value) => {
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n')
  renameSync(file + '.tmp', file)
}

export function createRoom({ topic, cwd, members, minutes = 10, worktree = null, chairSession = null }) {
  if (!topic?.trim()) throw new Error('議題が空です')
  const now = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const base = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  let id = base
  for (let n = 2; existsSync(join(cwd, 'hermestic', id)); n++) id = `${base}-${n}`
  const dir = join(cwd, 'hermestic', id)
  mkdirSync(dir, { recursive: true })
  const ignore = join(cwd, 'hermestic', '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n')
  const room = { id, topic: topic.trim(), dir, cwd, worktree, members, minutes, chairSession, createdAt: now.getTime() }
  writeJson(join(dir, 'room.json'), room)
  mkdirSync(HOME, { recursive: true })
  appendFileSync(INDEX, JSON.stringify({ id, dir }) + '\n')
  append(room, { kind: 'message', from: 'human', text: room.topic, topic: true })
  return room
}

export const listRooms = () => parseLines(INDEX).flatMap(({ dir }) => { try { return [loadDir(dir)] } catch { return [] } }).filter((room) => !room.launchError).reverse()
export const loadDir = (dir) => JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8'))
export function loadRoom(id) {
  const hit = parseLines(INDEX).findLast((entry) => entry.id === id)
  if (!hit) throw new Error(`部屋 ${id} が見つかりません`)
  return loadDir(hit.dir)
}
export function updateRoom(room, patch) {
  const next = { ...loadDir(room.dir), ...patch }
  writeJson(join(room.dir, 'room.json'), next)
  return next
}

export const append = (room, event) => appendFileSync(join(room.dir, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...event }) + '\n')
export const events = (room) => parseLines(join(room.dir, 'log.jsonl')).map((event, seq) => ({ seq, ...event }))
export const loadState = (room) => {
  const file = join(room.dir, 'state.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { handled: -1, seen: {}, sessions: {} }
}
export const saveState = (room, state) => writeJson(join(room.dir, 'state.json'), state)

const names = new Map()
// 番号が使い回され、別のプログラムを進行役と取り違えることがあるので、名前も確かめる。確かめられなければ null。
function isEngine(pid, key) {
  if (pid === process.pid) return true
  if (names.has(key)) return names.get(key)
  try {
    const known = /hermestic/.test(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
    names.set(key, known)
    return known
  } catch (error) { return error.status === 1 ? false : null }
}
const lockFile = (room) => join(room.dir, 'engine.pid')
// 確かめられないときは「動いている」とみなす。sure を付けると、確かなときだけ返す（止める相手を選ぶとき）。
export function enginePid(room, sure = false) {
  try {
    const pid = Number(readFileSync(lockFile(room), 'utf8'))
    if (!(pid > 0)) return null
    process.kill(pid, 0)
    const known = isEngine(pid, room.dir + pid)
    return known || (known === null && !sure) ? pid : null
  } catch { return null }
}
// 進行役は部屋に1つだけ。取れたら、外すための関数を返す。残骸を片付けられるのは、片付け札を取った1つだけ。
export function lockEngine(room) {
  const file = lockFile(room), mine = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`, broom = file + '.clean'
  const link = (to) => { try { linkSync(mine, to); return true } catch (error) { if (error.code === 'EEXIST') return false; throw error } }
  const unlock = () => { try { if (readFileSync(file, 'utf8') === String(process.pid)) rmSync(file) } catch {} }
  writeFileSync(mine, String(process.pid))
  try {
    if (link(file)) return unlock
    if (enginePid(room)) return null
    try { if (Date.now() - statSync(broom).mtimeMs > 10_000) rmSync(broom, { force: true }) } catch {}
    if (!link(broom)) return null
    try {
      if (enginePid(room)) return null
      rmSync(file, { force: true })
      return link(file) ? unlock : null
    } finally { rmSync(broom, { force: true }) }
  } finally { rmSync(mine, { force: true }) }
}

// 「成果物は必ずHTML」をここで守る。通らなければ議題を閉じられない。
export function checkResult(room) {
  const file = join(room.dir, RESULT)
  if (!existsSync(file)) return `成果物がありません。${file} に書いてください`
  const html = readFileSync(file, 'utf8')
  if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) return '成果物が完全なHTML文書ではありません（<html>〜</html> が必要）'
  const body = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '')
  if (body.length < 200) return '成果物の本文が短すぎます。結論・根拠・対立点・次の一歩を入れてください'
  if (/<(script|link|img|iframe)[^>]+(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html)) return '外部のファイルを読み込んでいます。1つのHTMLだけで表示できるようにしてください'
  return null
}

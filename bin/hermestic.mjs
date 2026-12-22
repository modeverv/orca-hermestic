#!/usr/bin/env node
// 議長が使うコマンド。
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nameOf, runEngine } from '../lib/engine.mjs'
import { available } from '../lib/members.mjs'
import { parseLineup } from '../lib/seats.mjs'
import { loadSettings } from '../lib/settings.mjs'
import { orca, openResult } from '../lib/orca.mjs'
import { append, checkResult, createRoom, enginePid, events, loadRoom, RESULT, updateRoom } from '../lib/room.mjs'

const self = fileURLToPath(import.meta.url)
const [cmd, ...rest] = process.argv.slice(2)
const flag = (name) => { const at = rest.indexOf('--' + name); return at < 0 ? undefined : rest[at + 1] }
const on = (name) => rest.includes('--' + name)
const stdin = () => readFileSync(0, 'utf8').trim()
const print = (room, list) => {
  const name = (id) => nameOf(room, id)
  for (const event of list) {
    if (event.kind === 'message') console.log(`[${event.seq}] ${name(event.from)}:\n${event.text}\n`)
    else if (event.kind === 'pass') console.log(`[${event.seq}] ${name(event.from)}: 追加なし\n`)
    else if (event.kind === 'error') console.log(`[${event.seq}] ${name(event.from)}: 失敗（${event.text}）\n`)
    else if (event.kind === 'cut') console.log(`[${event.seq}] ${name(event.from)}: 時間切れで打ち切り\n`)
    else if (event.kind === 'settled') console.log(`[${event.seq}] 一区切り: ${event.reason}\n`)
  }
}

const roster = (seats) => seats.map((seat) => `@${seat.id}（${seat.role}）`).join(' ')

const minutes = (raw) => {
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!(value > 0 && value <= 180)) throw new Error('時間は1〜180分で指定してください')
  return value
}

const run = {
  time() {
    const room = loadRoom(rest[0])
    if (!enginePid(room) || !room.deadline) throw new Error('時間を測っている議論がありません')
    const raw = rest[1] || ''
    const deadline = raw === '0' ? Date.now() : raw.startsWith('+') ? Math.max(room.deadline, Date.now()) + minutes(raw.slice(1)) * 60_000 : Date.now() + minutes(raw) * 60_000
    updateRoom(room, { deadline })
    append(room, { kind: 'clock', text: raw === '0' ? '結論に入ります' : `残り時間を約${Math.round((deadline - Date.now()) / 60_000)}分にしました` })
    console.log(raw === '0' ? '今の発言が終わったら、結論に入ります。' : '時間を変えました。')
  },
  members() {
    const room = loadRoom(rest[0])
    if (!rest[1]) return console.log(roster(room.members))
    if (enginePid(room)) throw new Error('討論中は席を変えられません。一区切りしてから変えてください')
    const members = parseLineup(rest.slice(1).join(' '), room.members, loadSettings().roles)
    updateRoom(room, { members })
    append(room, { kind: 'seats', text: members.map((seat) => `${seat.name}（${seat.role}）`).join('、') })
    console.log(roster(members))
  },
  new() {
    const from = rest[0] && !rest[0].startsWith('--') ? loadRoom(rest[0]) : null
    const members = flag('members') ? parseLineup(flag('members'), [], loadSettings().roles) : from?.members || parseLineup(available().join(', '), [], loadSettings().roles)
    const room = createRoom({ topic: stdin(), cwd: from?.cwd || process.cwd(), members, minutes: minutes(flag('minutes')) ?? from?.minutes, worktree: from?.worktree, chairSession: from?.chairSession })
    console.log(`部屋 ${room.id}\n参加者 ${roster(members)}\n成果物 ${join(room.dir, RESULT)}`)
  },
  async say() {
    const room = loadRoom(rest[0])
    const as = flag('as') || 'chair'
    if (!['human', 'chair'].includes(as)) throw new Error('--as は human か chair です')
    const text = stdin()
    if (!text) throw new Error('発言が空です。標準入力で渡してください')
    const restart = as === 'human' || flag('minutes')
    if (room.stoppedAt && !on('note')) {
      if (!restart) throw new Error('この議題は利用者が中止しました。続けたいと言われたら、その言葉を --as human で渡してください')
      updateRoom(room, { stoppedAt: null })
    }
    const since = events(room).length
    append(room, { kind: 'message', from: as, text, ...(on('note') ? {} : { ask: true, minutes: minutes(flag('minutes')) }) })
    if (on('note')) return console.log('記録だけしました。')
    if (room.chairSession && !on('wait')) {
      if (!enginePid(room)) spawn(process.execPath, [self, 'run', room.id], { detached: true, stdio: 'ignore', env: process.env }).unref()
      return console.log('参加者に渡しました。一区切りしたら、このチャットに知らせが届きます。待たずに番を終えてください。')
    }
    if (enginePid(room)) return console.log('進行中の討論に加えました。')
    await runEngine(room)
    print(room, events(room).filter((event) => event.seq > since))
  },
  async run() {
    const room = loadRoom(rest[0])
    const stop = new AbortController()
    process.on('SIGTERM', () => stop.abort())
    const done = await runEngine(room, { signal: stop.signal })
    if (!done || stop.signal.aborted) return
    const { chairSession } = loadRoom(room.id)
    if (!chairSession) return
    const read = `\`~/.hermestic/bin/hermestic show ${room.id} --since ${done.since}\``
    const text = done.concluded
      ? `【Hermestic】議論が終わり、${done.missing.length ? `最終見解が出ました。ただし ${done.missing.join('、')} からは出ていません` : '全員の最終見解が出ました'}（${done.reason}）。${read} で読み、成果物のHTMLを書いて閉じてください。`
      : `【Hermestic】${done.reason}${done.missing.length ? `（返事なし: ${done.missing.join('、')}）` : ''}。${read} で読み、利用者に短く伝えてください。成果物に関わるなら直してください。`
    try { await orca(['agent', 'send', chairSession, text, '--json']) }
    catch (error) {
      updateRoom(room, { unsent: text }) // 見張りが、あとで届け直す
      append(room, { kind: 'error', from: 'chair', text: '議長へ知らせが届きませんでした: ' + error.message.slice(0, 200) })
    }
  },
  show() {
    const room = loadRoom(rest[0])
    const since = Number(flag('since') ?? 0)
    print(room, events(room).filter((event) => event.seq >= since))
  },
  async stop() {
    const room = loadRoom(rest[0])
    const pid = enginePid(room, true)
    if (!pid && enginePid(room)) throw new Error('進行役かどうか確かめられないので、止めませんでした')
    if (!pid && (room.stoppedAt || room.finishedAt)) return console.log('動いていません。')
    updateRoom(room, { stoppedAt: Date.now() })
    // 論点が出る前や、成果物を書いている間は進行役がいない。それでも中止を記録し、見張りに声をかけさせない。
    if (pid) process.kill(pid, 'SIGTERM')
    else { updateRoom(room, { deadline: null }); append(room, { kind: 'settled', reason: '止めました' }) }
    if (on('tell') && room.chairSession) await orca(['agent', 'send', room.chairSession, `【Hermestic】利用者がパネルで部屋 ${room.id} を中止しました。この議題の作業をやめ、番を終えてください。成果物は要りません。`, '--json']).catch(() => {})
    console.log('止めました。')
  },
  async finish() {
    const room = loadRoom(rest[0])
    if (enginePid(room)) throw new Error('まだ討論中です。一区切りしてから閉じてください')
    const problem = checkResult(room)
    if (problem) throw new Error(problem)
    updateRoom(room, { finishedAt: Date.now() })
    append(room, { kind: 'result', path: join(room.dir, RESULT) })
    await openResult(room, false).catch(() => {})
    console.log('成果物を登録しました: ' + join(room.dir, RESULT))
  }
}
if (!run[cmd]) { console.error('使い方: hermestic new|members|time|say|show|stop|finish <部屋> …'); process.exit(2) }
try { await run[cmd]() } catch (error) { console.error('エラー: ' + error.message); process.exit(1) }

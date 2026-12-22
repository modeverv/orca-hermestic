import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
process.env.HERMESTIC_HOME = mkdtempSync(join(tmpdir(), 'h-home-'))
const { append, createRoom, events, loadDir, updateRoom } = await import('../lib/room.mjs')
const { runEngine } = await import('../lib/engine.mjs')
const { parseLineup } = await import('../lib/seats.mjs')
const { decide, facts } = await import('../lib/watch.mjs')
const MIN = 60_000
const make = () => updateRoom(createRoom({ topic: 't', cwd: mkdtempSync(join(tmpdir(), 'h-')), members: parseLineup('codex, claude') }), { chairSession: 's' })
const base = { running: false, crashed: false, started: true, stopped: false, last: 0, nudges: [], restarts: 0, owes: true, session: 's', draft: false }

test('成果物を忘れた議長に、間を空けて3回まで声をかけ、だめなら利用者に知らせる', () => {
  assert.equal(decide(base, 'done', 0.5 * MIN), null)
  assert.equal(decide(base, 'working', 60 * MIN), null)
  assert.equal(decide(base, 'done', 2 * MIN).do, 'wake')
  const one = [{ at: 2 * MIN }], three = [2, 5, 11].map((m) => ({ at: m * MIN }))
  assert.equal(decide({ ...base, nudges: one }, 'done', 4 * MIN), null)
  assert.equal(decide({ ...base, nudges: one }, 'done', 6 * MIN).do, 'wake')
  assert.equal(decide({ ...base, nudges: three }, 'done', 18 * MIN).do, 'tell')
  assert.equal(decide({ ...base, nudges: [...three, { at: 18 * MIN, tell: true }] }, 'done', 60 * MIN), null)
})
test('許可待ちの議長は起こさず、利用者に1度だけ知らせる', () => {
  assert.equal(decide(base, 'blocked', 1).do, 'tell')
  assert.equal(decide({ ...base, nudges: [{ at: 1, tell: true }] }, 'blocked', 2), null)
})
test('中止した議題、終わった議題、古い議題には何もしない', () => {
  assert.equal(decide({ ...base, stopped: true }, 'done', 9 * MIN), null)
  assert.equal(decide({ ...base, owes: false }, 'done', 9 * MIN), null)
  assert.equal(decide(base, 'done', 7 * 60 * MIN), null)
})
test('進行役が落ちた討論は、残り時間を引き継いで結論まで進む', async () => {
  const room = make(); append(room, { kind: 'message', from: 'chair', text: '始め', ask: true })
  let n = 0
  await assert.rejects(runEngine(room, { speak: async () => { if (++n > 2) throw new Error('crash'); return { text: 'a' } } }))
  const { deadline } = loadDir(room.dir)
  writeFileSync(join(room.dir, 'engine.pid'), '999999')
  const late = Date.now() + 20_000
  assert.equal(decide(facts(loadDir(room.dir)), 'done'), null)
  assert.equal(decide(facts(loadDir(room.dir)), 'done', late).do, 'restart')
  assert.equal(decide(facts(loadDir(room.dir)), 'done', late + 7 * 60 * MIN), null)
  assert.equal(decide({ ...facts(loadDir(room.dir)), restarts: 3 }, 'done', late).do, 'tell')
  let seen
  const done = await runEngine(room, { speak: async () => { seen ??= loadDir(room.dir).deadline; return { text: '(pass)' } } })
  assert.equal(seen, deadline); assert.ok(done.concluded)
  assert.ok(facts(loadDir(room.dir)).owes)
  assert.ok(events(room).some((event) => /再開/.test(event.text || '')))
})

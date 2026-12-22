import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
process.env.HERMESTIC_HOME = mkdtempSync(join(tmpdir(), 'h-home-'))
const { createRoom, events, listRooms, loadDir, updateRoom } = await import('../lib/room.mjs')
const { parseLineup } = await import('../lib/seats.mjs')
const { decide, facts } = await import('../lib/watch.mjs')
const cli = (args, input = '') => execFileSync(process.execPath, [fileURLToPath(new URL('../bin/hermestic.mjs', import.meta.url)), ...args], { input, encoding: 'utf8', stdio: 'pipe' })
const make = () => updateRoom(createRoom({ topic: 't', cwd: mkdtempSync(join(tmpdir(), 'h-')), members: parseLineup('codex, claude') }), { chairSession: 's' })
const later = Date.now() + 5 * 60_000

test('論点が出る前でも中止でき、見張りは声をかけない。議長だけでは再開できない', () => {
  const room = make()
  assert.equal(decide(facts(loadDir(room.dir)), 'done', later).do, 'wake')
  cli(['stop', room.id])
  assert.equal(events(room).at(-1).reason, '止めました'); assert.equal(decide(facts(loadDir(room.dir)), 'done', later), null)
  cli(['members', room.id, 'codex x2']); assert.equal(decide(facts(loadDir(room.dir)), 'done', later), null)
  assert.throws(() => cli(['say', room.id, '--as', 'chair'], '論点'), /中止/)
  cli(['say', room.id, '--as', 'human', '--note'], 'メモ'); assert.ok(loadDir(room.dir).stoppedAt)
  assert.match(cli(['stop', room.id]), /動いていません/)
})
test('終わった議題でも、届かなかった知らせは届け直す', () => {
  const room = updateRoom(make(), { concluded: true, concludedAt: 1, finishedAt: 2, unsent: '答えが出ました' })
  assert.deepEqual(decide(facts(room), 'done', later), { do: 'wake', text: '答えが出ました' })
})
test('壊れた部屋や、議長を始められなかった部屋があっても、一覧は出る', () => {
  const bad = make(), failed = make(), good = make()
  writeFileSync(join(bad.dir, 'room.json'), ''); updateRoom(failed, { launchError: 'x' })
  const ids = listRooms().map((room) => room.dir)
  assert.ok(ids.includes(good.dir)); assert.ok(!ids.includes(bad.dir)); assert.ok(!ids.includes(failed.dir))
})

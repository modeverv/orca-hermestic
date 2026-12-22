import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
process.env.HERMESTIC_HOME = mkdtempSync(join(tmpdir(), 'h-home-'))
const { append, createRoom } = await import('../lib/room.mjs')
const { runEngine } = await import('../lib/engine.mjs')
const { parseLineup } = await import('../lib/seats.mjs')
const { fill } = await import('../lib/prompts.mjs')
const { defaults, GUIDE, loadSettings, saveSettings } = await import('../lib/settings.mjs')

test('初期の基本プロンプトは、PCとWebを自由に調べるよう促す', () => {
  const { base } = defaults().prompts
  assert.match(base, /作業フォルダの外も含めて.*自由に/); assert.match(base, /Webも自由に/)
})
test('空の項目がある行は落とし、知らない項目は残す', () => {
  assert.equal(fill('a {x}\n残り{t}分\n{?}', { x: '1', t: '' }), 'a 1\n{?}')
})
test('議論の途中でプロンプトを変えると、次の発言から効く', async () => {
  const room = createRoom({ topic: 't', cwd: mkdtempSync(join(tmpdir(), 'h-')), members: parseLineup('codex, claude') })
  append(room, { kind: 'message', from: 'chair', text: '始め', ask: true })
  const prompts = []
  await runEngine(room, { speak: async (seat, { prompt }) => {
    prompts.push(prompt)
    if (prompts.length === 2) { const now = loadSettings(); saveSettings({ ...now, prompts: { ...now.prompts, base: '新しい基本 {役割の説明}', turn: '俳句で答える' }, roles: now.roles.map((r) => r.label === '広げる' ? { ...r, text: '夢を語る役' } : r) }) }
    return { session: seat.id, text: prompts.length < 3 ? 'a' : '(pass)' }
  } })
  assert.doesNotMatch(prompts[0], /俳句/)
  assert.match(prompts[2], /進め方が変わりました/); assert.match(prompts[2], /新しい基本/); assert.match(prompts[2], /俳句/)
  assert.ok(prompts.slice(2).some((text) => /夢を語る役/.test(text)))
  assert.doesNotMatch(prompts.at(-1), /進め方が変わりました/)
})
test('空や重複は保存せず、手引きの変更は議長が読むファイルに出る', () => {
  const now = loadSettings()
  assert.throws(() => saveSettings({ ...now, prompts: { ...now.prompts, base: ' ' } }), /空/)
  assert.throws(() => saveSettings({ ...now, roles: [now.roles[0], now.roles[0]] }), /同じ名前/)
  saveSettings({ ...now, chair: '手引き改' }); assert.equal(readFileSync(GUIDE, 'utf8'), '手引き改')
  saveSettings(defaults()); assert.deepEqual(loadSettings(), defaults())
})
test('議論の途中でプラグインの場所が消えても、設定を読める', async () => {
  const { cpSync, mkdtempSync, rmSync } = await import('node:fs')
  const copy = mkdtempSync(join(tmpdir(), 'hermestic-old-'))
  cpSync(new URL('..', import.meta.url), copy, { recursive: true, filter: (path) => !path.includes('/.git') })
  const old = await import(join(copy, 'lib/settings.mjs'))
  rmSync(copy, { recursive: true })
  assert.match(old.loadSettings().chair, /議長の手引き/)
})

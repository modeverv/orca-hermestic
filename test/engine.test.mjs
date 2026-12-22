import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
process.env.HERMESTIC_HOME = mkdtempSync(join(tmpdir(), 'hermestic-home-'))
const { append, checkResult, createRoom, enginePid, events, loadDir, updateRoom } = await import('../lib/room.mjs')
const { isPass, runEngine } = await import('../lib/engine.mjs')
const { command, parse } = await import('../lib/members.mjs')
const { formatLineup, mentions, parseLineup } = await import('../lib/seats.mjs')

const make = (line = 'codex, claude, agy') => createRoom({ topic: '昼食', cwd: mkdtempSync(join(tmpdir(), 'hermestic-')), members: parseLineup(line) })
const ask = (room, text, from = 'chair') => append(room, { kind: 'message', from, text, ask: true })
const said = (room) => events(room).filter((e) => e.kind === 'message' && !['human', 'chair'].includes(e.from)).map((e) => e.from)
// 1回の発言に30秒かかる、にせの時計と参加者。
const clock = () => { let t = Date.now(); return { now: () => t, tick: (ms = 30_000) => { t += ms } } }
const script = (lines, hook) => { const calls = []; return { calls, speak: async ({ id }, args) => { calls.push({ id, ...args }); await hook?.(id, calls.length); return { session: 's-' + id, text: lines[id]?.shift() ?? '(pass)' } } } }

test('名指しと別名、全員、passを読み分ける', () => {
  const all = parseLineup('codex, claude, agy')
  assert.deepEqual(mentions('@Codex と @gemini、@議長 へ', all), ['codex', 'agy'])
  assert.deepEqual(mentions('@全員 どう？', all), ['codex', 'claude', 'agy'])
  assert.deepEqual(mentions('a@example.com と @allow', all), [])
  assert.ok(isPass(' (pass) ')); assert.ok(isPass('（pass）')); assert.ok(!isPass('passは使わない'))
})
test('成果物は完結したHTMLだけを受け付ける', () => {
  const room = make(); const put = (html) => writeFileSync(join(room.dir, 'result.html'), html)
  assert.match(checkResult(room), /ありません/)
  put('# md'); assert.match(checkResult(room), /HTML/)
  put('<html><body>短い</body></html>'); assert.match(checkResult(room), /短すぎ/)
  const body = '結論'.repeat(150)
  put(`<html><script src="https://x.test/a.js"></script>${body}</html>`); assert.match(checkResult(room), /外部/)
  put(`<html><body><a href="https://x.test">出典</a>${body}</body></html>`); assert.equal(checkResult(room), null)
})
test('参加者は、調べる道具を持ち、書き込みは止められて起動する', () => {
  for (const session of [null, 'abc']) {
    assert.match(command({ engine: 'codex' }, session, 'q').argv.join(' '), /read-only/)
    const claude = command({ engine: 'claude' }, session, 'q').argv.join(' ')
    assert.match(claude, /Bash,WebSearch,WebFetch/); assert.doesNotMatch(claude, /Write|Edit/); assert.match(claude, /^sandbox-exec/)
    assert.match(command({ engine: 'codex' }, session, 'q').argv.join(' '), /web_search="live"/)
    assert.equal(command({ engine: 'agy' }, session, 'q').argv[0], 'sandbox-exec')
  }
  assert.equal(parse('codex', '{"type":"thread.started","thread_id":"t"}\n{"type":"item.completed","item":{"type":"agent_message","text":"hi"}}').text, 'hi')
})

test('1行の編成から、呼び名と重ならない役割の付いた席を作る', () => {
  const seats = parseLineup('opus x 3 , agy x 2')
  assert.deepEqual(seats.map((s) => s.id), ['opus1', 'opus2', 'opus3', 'agy1', 'agy2'])
  assert.equal(new Set(seats.map((s) => s.role)).size, 5)
  assert.deepEqual(seats.map((s) => s.model), ['opus', 'opus', 'opus', null, null])
  assert.equal(formatLineup(seats), 'opus x3, agy x2')
  for (const line of ['opus×3、agy*2', 'opus x3,agy x2']) assert.equal(formatLineup(parseLineup(line)), 'opus x3, agy x2')
  const custom = parseLineup('codex:gpt-6.3-astra x2 = 疑う/法律の目, fable')
  assert.deepEqual(custom.map((s) => [s.id, s.role]).slice(0, 2), [['codex1', '疑う'], ['codex2', '法律の目']])
  assert.equal(formatLineup(custom), 'codex:gpt-6.3-astra x2, fable')
  assert.equal(parseLineup('opus x2', [{ id: 'opus2', role: '反対する' }])[1].role, '反対する')
  assert.throws(() => parseLineup('opus x9'), /1〜8/); assert.throws(() => parseLineup('opus x5, agy x5'), /8人/); assert.throws(() => parseLineup('foo'), /分かりません/)
})
test('同じモデルが並んでも、個人とグループを名指しできる', () => {
  const seats = parseLineup('opus x3, sonnet, agy x2')
  assert.deepEqual(mentions('@opus2 は？', seats), ['opus2'])
  assert.deepEqual(mentions('@agy は？', seats), ['agy1', 'agy2'])
  assert.deepEqual(mentions('@claude は？', seats), ['opus1', 'opus2', 'opus3', 'sonnet'])
})
test('同じモデルの席は別々の会話を持ち、モデルを変えたら読み直す', async () => {
  const room = make('opus x2'); ask(room, '始め')
  const run = async (target) => { const calls = []; await runEngine(target, { speak: async (seat, args) => { calls.push({ ...seat, ...args }); return { session: seat.id + seat.model, text: '(pass)' } } }); return calls }
  assert.deepEqual((await run(room)).slice(0, 2).map((c) => c.role), ['広げる', '疑う'])
  ask(room, '@opus2 続き'); assert.equal((await run(room))[0].session, 'opus2opus')
  const changed = { ...room, members: room.members.map((s) => s.id === 'opus2' ? { ...s, model: 'claude-opus-5-5' } : s) }
  ask(room, '@opus2 再開'); const [again] = await run(changed)
  assert.equal(again.session, undefined); assert.match(again.prompt, /あなたは合議の参加者/)
  assert.match(command({ engine: 'claude', model: 'opus' }, null, 'q').argv.join(' '), /--model=opus/)
  assert.match(command({ engine: 'codex', model: 'm' }, 's', 'q').argv.join(' '), /--model m -$/)
})

const finals = (room) => events(room).filter((e) => e.final).map((e) => e.from)
test('決めた時間まで議論し、時間が来たら全員が最終見解を出す', async () => {
  const room = createRoom({ topic: 't', cwd: mkdtempSync(join(tmpdir(), 'h-')), members: parseLineup('opus x3, agy x2'), minutes: 10 }); ask(room, '始め')
  const { now, tick } = clock(); const began = now(); const calls = []
  const done = await runEngine(room, { now, speak: async (seat, args) => { calls.push({ id: seat.id, ...args }); if (!/最終見解を/.test(args.prompt)) tick(); return { session: seat.id, text: seat.id === 'opus1' ? '@opus2 どう？' : '@opus1 こう' } } })
  assert.match(done.reason, /時間/); assert.ok(done.concluded)
  assert.ok(now() - began >= 600_000 && now() - began <= 630_000, String(now() - began))
  assert.deepEqual(finals(room).sort(), ['agy1', 'agy2', 'opus1', 'opus2', 'opus3'])
  const talk = said(room).slice(5, -5)
  for (const id of ['opus3', 'agy1', 'agy2']) assert.ok(talk.includes(id), id + ' に番が回らない: ' + talk)
  assert.match(calls[5].prompt, /残り時間はおよそ\d分/)
  for (const call of calls.slice(0, 5)) assert.doesNotMatch(call.prompt, /どう？|こう\n/)
})
test('全員が出し切ったら、時間前でも結論に入る', async () => {
  const room = make(); ask(room, '始め'); const { calls, speak } = script({ codex: ['a'], claude: ['b'], agy: ['c'] })
  const done = await runEngine(room, { speak }); assert.match(done.reason, /出し切/); assert.equal(calls.length, 9)
})
test('途中の割り込みは次の番で扱い、時計は巻き戻さない', async () => {
  const room = make(); ask(room, '始め'); const { now, tick } = clock(); let deadline
  const { calls, speak } = script({ codex: ['@claude @agy a', 'x'], claude: ['b', 'c', '割り込みに回答'], agy: ['d'] }, (id, n) => { tick(); if (n === 4) { deadline = loadDir(room.dir).deadline; ask(room, '@claude 予算は500円', 'human') } if (n === 5) assert.equal(loadDir(room.dir).deadline, deadline) })
  await runEngine(room, { speak, now })
  assert.equal(calls[4].id, 'claude'); assert.match(calls[4].prompt, /500円/)
})
test('いま結論へ、を押すと今の発言のあとで結論に入る', async () => {
  const room = make(); ask(room, '始め'); let n = 0
  const done = await runEngine(room, { speak: async ({ id }) => { if (++n === 4) updateRoom(room, { deadline: Date.now() - 1 }); return { text: id + ' @codex @claude' } } })
  assert.match(done.reason, /時間/); assert.equal(n, 7)
})
test('結論のあとの質問は、聞かれた人だけが答える', async () => {
  const room = make(); ask(room, '始め'); await runEngine(room, { speak: script({}).speak })
  ask(room, '@codex 費用は？', 'human'); const { calls, speak } = script({ codex: ['百円'] })
  const done = await runEngine(room, { speak }); assert.deepEqual(calls.map((c) => c.id), ['codex']); assert.equal(done.concluded, false)
})
test('続けて失敗した人を外して進め、全員だめなら止まる', async () => {
  const room = make('codex, claude'); ask(room, '始め'); let n = 0
  await runEngine(room, { speak: async ({ id }) => { n++; return id === 'codex' ? { error: '枠切れ' } : { text: '(pass)' } } })
  assert.ok(n < 8); assert.ok(events(room).some((e) => e.text === '枠切れ'))
  const dead = make('codex, claude'); ask(dead, '始め')
  assert.match((await runEngine(dead, { speak: async () => ({ error: 'x' }) })).reason, /返事がありません/)
})
test('全員が失敗したら、結論が出たことにしない。一部なら欠けた人を伝える', async () => {
  const dead = make('codex, claude'); ask(dead, '始め')
  const none = await runEngine(dead, { speak: async () => ({ error: 'login expired' }) })
  assert.equal(none.concluded, false); assert.match(none.reason, /返事がありません/); assert.ok(!loadDir(dead.dir).concluded)
  const room = make('codex, claude'); ask(room, '始め')
  const some = await runEngine(room, { speak: async ({ id }) => id === 'codex' ? { error: 'x' } : { text: '(pass)'.replace('pass', '賛成') } })
  assert.ok(some.concluded); assert.deepEqual(some.missing, ['Codex'])
})
test('失敗した会話は捨て、記録から読み直す', async () => {
  const room = make('codex, claude'); ask(room, '始め'); const calls = []; let n = 0
  await runEngine(room, { speak: async ({ id }, args) => { if (id === 'codex') { calls.push(args); if (++n === 2) return { error: '会話がない' } } return { session: 's' + n, text: n < 4 ? id + ' の話' : '(pass)' } } })
  assert.equal(calls[1].session, 's1'); assert.equal(calls[2].session, undefined); assert.match(calls[2].prompt, /あなたは合議の参加者/)
})
test('調べものの長い人を待たずに、ほかの人は話を進める', async () => {
  const room = make('codex, claude, agy'); ask(room, '始め'); let release; const slow = new Promise((resolve) => { release = resolve }); let n = 0
  const done = await runEngine(room, { patience: 20, speak: async ({ id }, { prompt }) => {
    if (/最終見解を/.test(prompt)) return { text: '終' }
    if (id === 'agy' && !n++) { await slow; return { text: '調べた結果' } }
    const talk = said(room).length; if (talk === 4) release()
    return { text: talk < 5 ? id + ' の話' : '(pass)' } } })
  assert.match(done.reason, /出し切/); assert.ok(said(room).indexOf('agy') >= 4, said(room).join()); assert.deepEqual(finals(room).sort(), ['agy', 'claude', 'codex'])
})
test('時間が来ても話し終えない人は打ち切り、最終見解は聞く', async () => {
  const room = make('codex, claude'); ask(room, '始め')
  const done = await runEngine(room, { patience: 10, grace: 10, speak: async ({ id }, { prompt, signal }) => {
    if (/最終見解を/.test(prompt)) return { text: '終' }
    if (id === 'claude') { updateRoom(room, { deadline: Date.now() - 1 }); return { text: 'a' } }
    await new Promise((resolve) => signal.addEventListener('abort', resolve)); return { error: '中断' } } })
  assert.deepEqual(done.missing, []); assert.ok(events(room).some((e) => e.kind === 'cut' && e.from === 'codex')); assert.ok(!events(room).some((e) => e.kind === 'error'))
})
test('最終見解の途中で止めたら、結論済みにしない', async () => {
  const room = make('codex, claude'); ask(room, '始め'); const stop = new AbortController()
  const done = await runEngine(room, { signal: stop.signal, speak: async (_, { prompt }) => { if (/最終見解を/.test(prompt)) stop.abort(); return { text: '(pass)' } } })
  assert.equal(done.reason, '止めました'); assert.equal(done.concluded, false); assert.ok(!loadDir(room.dir).concluded)
})
test('続けて届いた質問は全部に答え、途中で落ちても消えない', async () => {
  const room = make(); ask(room, '始め'); await runEngine(room, { speak: script({}).speak }); updateRoom(room, { concluded: true })
  ask(room, '@codex 費用は？', 'human'); ask(room, '@agy 期間は？', 'human')
  await assert.rejects(runEngine(room, { speak: async ({ id }) => { if (id === 'agy') throw new Error('crash'); return { text: '百円' } } }))
  const { calls, speak } = script({ agy: ['3日'] }); await runEngine(room, { speak }); assert.deepEqual(calls.map((c) => c.id), ['agy'])
})
test('進行役は1つだけ。同時に始めても二重に動かない', async () => {
  const room = make('codex, claude'); ask(room, '始め'); writeFileSync(join(room.dir, 'engine.pid'), '999999')
  const all = await Promise.all([1, 2, 3].map(() => runEngine(room, { speak: script({}).speak })))
  assert.equal(all.filter(Boolean).length, 1)
  writeFileSync(join(room.dir, 'engine.pid'), '1'); assert.equal(enginePid(room), null)
})
test('答えている間に同じ人へ届いた質問も、消えずに答える', async () => {
  const room = make(); ask(room, '始め'); await runEngine(room, { speak: script({}).speak })
  ask(room, '@codex 費用は？', 'human'); const prompts = []
  await runEngine(room, { speak: async ({ id }, { prompt }) => { prompts.push(prompt); if (prompts.length === 1) ask(room, '@codex 期間は？', 'human'); return { text: '答え' } } })
  assert.equal(prompts.length, 2); assert.match(prompts[1], /期間/)
  ask(room, '@codex 場所は？', 'human'); assert.match((await runEngine(room, { speak: async () => ({ error: 'x' }) })).reason, /返事がありません/)
})
test('議論の途中で時間を付けて話すと、残り時間が変わる', async () => {
  const room = make('codex, claude'); ask(room, '始め'); let n = 0, deadline
  await runEngine(room, { speak: async ({ id }) => { if (++n === 1) append(room, { kind: 'message', from: 'chair', text: 'もっと', ask: true, minutes: 60 }); if (n === 3) deadline = loadDir(room.dir).deadline; return { text: n < 4 ? id : '(pass)' } } })
  assert.ok(deadline - Date.now() > 59 * 60_000)
})

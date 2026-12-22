// パネルと議長チャットをつなぐ。討論そのものは bin/hermestic.mjs が別プロセスで進める。
import { execFile, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { available, PATH } from './lib/members.mjs'
import { openResult, orca } from './lib/orca.mjs'
import { append, createRoom, enginePid, events, HOME, listRooms, loadRoom, RESULT, updateRoom } from './lib/room.mjs'
import { buildSeats } from './lib/seats.mjs'
import { defaults, GUIDE, loadSettings, saveSettings, writeGuide } from './lib/settings.mjs'
import { decide, facts } from './lib/watch.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const cli = join(here, 'bin', 'hermestic.mjs')
const command = join(HOME, 'bin', 'hermestic')
const fail = (message) => Object.assign(new Error(message), { code: 'hermestic' })

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`
function installCommand() {
  mkdirSync(join(HOME, 'bin'), { recursive: true })
  writeFileSync(command, `#!/bin/sh\nPATH="${PATH.split(':').slice(0, 3).join(':')}:$PATH"\ncli=${quote(cli)}\n# Node.js がなければ、Orcaに入っているものを使う。\ncommand -v node >/dev/null && exec node "$cli" "$@"\nELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} "$cli" "$@"\n`)
  chmodSync(command, 0o755)
}
const run = (...args) => new Promise((resolve, reject) => execFile(command, args, { timeout: 20_000 }, (error, stdout, stderr) =>
  error ? reject(fail((stderr || error.message).trim().replace(/^エラー: /, ''))) : resolve(stdout.trim())))

const sizeOf = (room) => { try { return statSync(join(room.dir, 'log.jsonl')).size } catch { return 0 } }
const summary = (room) => {
  const running = Boolean(enginePid(room))
  const all = events(room)
  const speaking = new Map()
  if (running) for (const event of all) {
    if (event.kind === 'thinking') speaking.set(event.from, event.at)
    else speaking.delete(event.from)
  }
  return {
    id: room.id, topic: room.topic, cwd: room.cwd, members: room.members, minutes: room.minutes, deadline: running ? room.deadline ?? null : null,
    running, closing: running && all.findLast((event) => event.kind === 'phase' || event.ask)?.kind === 'phase',
    speaking: [...speaking].map(([id, at]) => ({ id, at })), finishedAt: room.finishedAt || null,
    started: all.some((event) => event.ask), concluded: Boolean(room.concluded),
    stopped: !running && (Boolean(room.stoppedAt) || all.findLast((event) => event.kind !== 'nudge')?.reason === '止めました')
  }
}
const bare = (id) => String(id || '').replace(/^orca_session_id:/, '')

export default function activate(orcaApi) {
  installCommand()
  writeGuide()

  const workspace = async () => {
    const context = await orcaApi.host.call('workspace.readContext')
    if (!context?.workspaceId) throw fail('先にOrcaで作業フォルダを開いてください')
    const { workspaces } = await orcaApi.host.call('workspace.list')
    const hit = workspaces.find((item) => item.id === context.workspaceId || item.id.endsWith(context.workspaceId) || context.workspaceId.endsWith(item.id))
    if (!hit) throw fail('開いている作業フォルダの場所が分かりませんでした')
    if (hit.hostId && hit.hostId !== 'local') throw fail('このMacの作業フォルダだけで使えます')
    return { path: hit.path, selector: 'path:' + hit.path, name: basename(hit.path) }
  }

  let models
  orcaApi.panels.handle('setup', async () => {
    const place = await workspace().then(({ path, name }) => ({ path, name }), (error) => ({ error: error.message }))
    models ??= orca(['agent', 'models', '--json']).then((list) => Object.fromEntries(list
      .map(({ agent, models: items }) => [{ antigravity: 'agy' }[agent] || agent, items.map(({ id, label }) => ({ id, label: label || id }))])
      .filter(([engine]) => ['claude', 'codex', 'agy'].includes(engine)))).catch(() => { models = undefined; return {} })
    return { place, engines: available(), models: await models }
  })
  orcaApi.panels.handle('settings', () => ({ now: loadSettings(), defaults: defaults() }))
  orcaApi.panels.handle('saveSettings', (input) => { try { return { now: saveSettings(input), defaults: defaults() } } catch (error) { throw fail(error.message) } })
  orcaApi.panels.handle('rooms', () => listRooms().slice(0, 30).map((room) => ({ id: room.id, topic: room.topic.slice(0, 80), finishedAt: room.finishedAt || null, stopped: Boolean(room.stoppedAt), running: Boolean(enginePid(room)) })))
  orcaApi.panels.handle('room', ({ id, since = 0 }) => {
    const room = loadRoom(id)
    return { room: summary(room), events: events(room).filter((event) => event.seq >= since && event.kind !== 'thinking') }
  })
  orcaApi.panels.handle('start', async ({ topic, seats, minutes, chairModel }) => {
    const place = await workspace()
    const members = buildSeats(seats, [], loadSettings().roles)
    const missing = members.find((seat) => !available().includes(seat.engine))
    if (missing) throw fail(`${missing.name} のCLIがこのMacに見つかりません`)
    if (!available().includes('claude')) throw fail('議長になる claude コマンドが見つかりません。Claude Code を入れて、ログインしてください')
    if (!(minutes > 0 && minutes <= 180)) throw fail('時間は1〜180分で指定してください')
    let room = createRoom({ topic, cwd: place.path, members, minutes, worktree: place.selector })
    const prompt = `あなたは合議の議長です。最初に ${GUIDE} を読み、そのとおりに進めてください。

部屋: ${room.id}
議論の時間: ${minutes}分
参加者: ${members.map((seat) => `@${seat.id}（${seat.role}）`).join('、')}
成果物: ${join(room.dir, RESULT)}

議題:
${room.topic}`
    try {
      const launched = await orca(['agent', 'launch', '--agent', 'claude', '--surface', 'chat', '--worktree', place.selector, ...(chairModel ? ['--model', chairModel] : []), '--prompt', prompt, '--focus', '--json'])
      const session = launched?.outcome?.sessionId
      if (!session) throw new Error('議長のチャットのIDが取れませんでした: ' + JSON.stringify(launched).slice(0, 300))
      room = updateRoom(room, { chairSession: session })
    } catch (error) {
      updateRoom(room, { launchError: error.message }) // 一覧には出さない。議題はパネルの欄に残る
      throw fail('議長のチャットを始められませんでした: ' + error.message)
    }
    return { id: room.id }
  })
  orcaApi.panels.handle('time', ({ id, value }) => run('time', id, value))
  orcaApi.panels.handle('stop', ({ id }) => run('stop', id, '--tell'))
  orcaApi.panels.handle('result', async ({ id }) => { await openResult(loadRoom(id), true); return null })
  orcaApi.commands.register('hermestic.open', () => openPanel())

  // IDは入れ方で変わる（GitHubなら所有者名、開発フォルダなら local）ので、一覧から自分を探す。
  const openPanel = async () => {
    const { plugins } = await orca(['plugin', 'list', '--json'])
    const mine = plugins.filter((item) => item.pluginKey.endsWith('.hermestic'))
    const { pluginKey } = mine.find((item) => item.status === 'running') || mine[0]
    await orca(['plugin', 'open', pluginKey, '--panel', 'room', '--json'])
    return 'パネルを開きました'
  }

  // 記録ファイルの伸びを見て、パネル・ステータスバー・通知へ流す。
  const seen = new Map()
  let bar
  const tick = () => {
    let running = 0
    for (const room of listRooms().slice(0, 30)) {
      const live = Boolean(enginePid(room))
      if (live) running++
      const mark = [sizeOf(room), live, room.deadline, room.finishedAt, room.chairSession].join('|')
      const before = seen.get(room.id)
      if (before?.mark === mark) continue
      seen.set(room.id, { mark, finishedAt: room.finishedAt })
      if (!before && !first) orcaApi.panels.post('changed', { id: room.id, fresh: true })
      else if (before) orcaApi.panels.post('changed', { id: room.id })
      if (before && room.finishedAt && room.finishedAt !== before.finishedAt)
        orcaApi.host.call('notifications.show', { title: 'Hermestic: 成果物ができました', body: room.topic.slice(0, 100) }).catch(() => {})
    }
    first = false
    const text = running ? `合議中 ${running}` : 'Hermestic'
    if (text !== bar) { bar = text; orcaApi.host.call('statusBar.update', { id: 'hermestic', text, tone: running ? 'accent' : 'neutral' }).catch(() => {}) }
  }
  let first = true

  // 見張り。止まった討論は起こし直し、番を忘れた議長には声をかけ、だめなら利用者に知らせる。
  let watching = false
  const watch = async () => {
    if (watching) return
    watching = true
    try {
      const rooms = listRooms().slice(0, 10).map((room) => ({ room, fact: facts(room) }))
        .filter(({ fact }) => decide(fact, 'done') || decide(fact, 'blocked'))
      if (!rooms.length) return
      const { agents } = await orca(['agent', 'list', '--json'])
      for (const { room, fact } of rooms) {
        const chair = agents.find((agent) => bare(agent.orcaSessionId) === bare(fact.session))
        const step = decide(fact, chair?.state ?? null)
        if (!step) continue
        const note = (text, extra) => append(room, { kind: 'nudge', text, ...extra })
        if (step.do === 'restart') {
          note('進行役が止まっていたので、起こし直しました', { restart: true })
          spawn(command, ['run', room.id], { detached: true, stdio: 'ignore' }).unref()
        } else if (step.do === 'wake') {
          note(fact.unsent ? '議長への知らせを届け直します' : '議長に声をかけました：' + step.text)
          await orca(['agent', 'send', fact.session, fact.unsent || `【Hermestic・見張り】部屋 ${room.id} が止まっています。${step.text}。手順は ${GUIDE} にあります。`, '--json'])
          if (fact.unsent) updateRoom(room, { unsent: null })
        } else {
          note(step.text, { tell: true })
          await orcaApi.host.call('notifications.show', { title: 'Hermestic', body: step.text })
        }
      }
    } catch (error) { orcaApi.log('見張り: ' + error.message) } finally { watching = false }
  }
  const guard = setInterval(watch, 15_000)
  const timer = setInterval(() => { try { tick() } catch (error) { orcaApi.log(String(error)) } }, 800)
  return { dispose: () => { clearInterval(timer); clearInterval(guard) } }
}

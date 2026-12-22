// 討論の進行。決めた時間まで話し、時間が来たら全員が最終見解を出して議長へ戻す。
import { speak as speakCli } from './members.mjs'
import { append, events, loadDir, loadState, lockEngine, saveState, updateRoom } from './room.mjs'
import { fill, valuesFor } from './prompts.mjs'
import { mentions } from './seats.mjs'
import { loadSettings } from './settings.mjs'

const MINUTE = 60_000
const MAX_TURNS = 120 // 時間の指定を間違えても、使いすぎないための歯止め
const FOLLOW_TURNS = 6
const GRACE = 45_000 // 時間が来たとき、話しかけの人を待つ長さ
const PATIENCE = 60_000 // 1人の返事をこれより長くは待たず、調べている間に次の人へ回す
export const DEFAULT_MINUTES = 10
const LABEL = { human: '利用者', chair: '議長', engine: '進行役' }
export const nameOf = (room, id) => LABEL[id] || room.members.find((seat) => seat.id === id)?.name || id

export const isPass = (text) => /^[\s"'「（(]*pass[\s"'」）).。]*$/i.test(text)

export function buildPrompt(room, seat, all, seen, { leftMs = null, closing = false, settings = loadSettings(), renew = false } = {}) {
  const delta = all.filter((event) => event.kind === 'message' && event.seq > seen && event.from !== seat.id)
    .map((event) => `### ${nameOf(room, event.from)}${event.topic ? '（議題）' : ''}\n${event.text}`).join('\n\n')
  const values = valuesFor(room.members, seat, settings.roles, leftMs === null || closing ? 0 : Math.max(1, Math.round(leftMs / MINUTE)))
  values.発言の目安 = leftMs === null ? '3' : leftMs > 6 * MINUTE ? '3' : leftMs > 3 * MINUTE ? '2' : '1'
  const intro = seen < 0 ? fill(settings.prompts.base, values) + '\n\nここまでの発言です。'
    : (renew ? `進め方が変わりました。ここからは次に従ってください。\n\n${fill(settings.prompts.base, values)}\n\n` : '') + '前回のあなたの番より後の発言です。'
  return `${intro}\n\n${delta || '（なし）'}\n\n---\n${fill(closing ? settings.prompts.closing : settings.prompts.turn, values)}`
}

export async function runEngine(room, { speak = speakCli, signal, now = Date.now, patience = PATIENCE, grace = GRACE } = {}) {
  const unlock = lockEngine(room)
  if (!unlock) return null
  // 前の進行役が議論の途中で落ちていたら、残り時間を引き継いで続ける。
  const before = loadDir(room.dir)
  let resume = Boolean(before.deadline && !before.concluded)
  const state = loadState(room)
  const ids = room.members.map((seat) => seat.id)
  const start = events(room).length
  const failures = {}
  const busy = new Map() // 話している人 → { stop, done }
  let turns = 0
  let reason = null
  let concluded = false
  let missing = []

  // まだ扱っていない発言をまとめて返す。続けて届いた質問を、最後の1つだけにしない。
  const pending = (after = state.handled) => {
    const asks = events(room).filter((event) => event.ask && event.seq > after)
    return asks.length ? { asks, seq: asks.at(-1).seq, minutes: asks.findLast((event) => event.minutes)?.minutes } : null
  }
  const handled = (seq) => { state.handled = seq; saveState(room, state) }
  // ほかの人の、まだ読んでいない発言があるか。これがない人は、いまは話すことがない。
  const hasNews = (id, all) => all.some((event) => event.kind === 'message' && event.seq > (state.seen[id] ?? -1) && event.from !== id)

  const turn = async (id, options) => {
    const seat = room.members.find((item) => item.id === id)
    const forget = () => { delete state.sessions[id]; delete state.seen[id] }
    // 席のモデルが変わったら、前の会話は続けずに最初から読ませる。
    const key = `${seat.engine}:${seat.model || ''}`
    if (state.models?.[id] !== key) { forget(); state.models = { ...state.models, [id]: key } }
    const settings = loadSettings()
    const base = fill(settings.prompts.base, valuesFor(room.members, seat, settings.roles, 0))
    const renew = id in state.seen && state.base?.[id] !== base
    const all = events(room)
    append(room, { kind: 'thinking', from: id })
    const timeoutMs = options.closing ? 3 * MINUTE : 6 * MINUTE
    turns++
    const out = await speak(seat, { session: state.sessions[id], prompt: buildPrompt(room, seat, all, state.seen[id] ?? -1, { ...options, settings, renew }), cwd: room.cwd, signal: options.signal, timeoutMs })
    if (options.signal.aborted) { // 失敗ではなく、こちらの都合で止めた
      forget()
      if (!signal?.aborted) append(room, { kind: 'cut', from: id })
      saveState(room, state)
      return null
    }
    if (out.error) {
      failures[id] = (failures[id] || 0) + 1
      forget() // 壊れた会話を続けない。次は記録から読み直す
      append(room, { kind: 'error', from: id, text: out.error })
      saveState(room, state)
      return null
    }
    failures[id] = 0
    if (out.session) state.sessions[id] = out.session
    state.seen[id] = all.at(-1).seq
    state.base = { ...state.base, [id]: base }
    const pass = isPass(out.text)
    append(room, pass ? { kind: 'pass', from: id } : { kind: 'message', from: id, text: out.text.trim(), ...(options.closing ? { final: true } : {}) })
    saveState(room, state)
    return pass ? null : out.text
  }
  const begin = (id, options, then) => {
    const own = new AbortController()
    const stop = () => own.abort()
    if (signal?.aborted) stop()
    signal?.addEventListener('abort', stop, { once: true })
    const done = turn(id, { ...options, signal: own.signal }).then((text) => then?.(id, text))
      .finally(() => { busy.delete(id); signal?.removeEventListener('abort', stop) })
    done.catch(() => {}) // 例外は、待っている側で受け取る
    busy.set(id, { stop, done })
    return done
  }
  // 誰かが話し終えるか、少し経つまで待つ。
  const wait = async (ms) => {
    let timer
    try { await Promise.race([...[...busy.values()].map(({ done }) => done), new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, Math.min(ms, 1000))) })]) }
    finally { clearTimeout(timer) }
  }

  // 時間を決めた議論。誰かが黙り込んだままにならないよう、間の空いた人へ番を回す。
  const discuss = async (ask) => {
    if (ask) updateRoom(room, { deadline: now() + (ask.minutes || room.minutes || DEFAULT_MINUTES) * MINUTE, concluded: false })
    const left = () => loadDir(room.dir).deadline - now()
    const last = Object.fromEntries(ids.map((id) => [id, 0]))
    let queue = [], pulled = 0, hold = [], until = 0
    const take = ({ asks, seq, minutes }) => {
      handled(seq)
      if (minutes) updateRoom(room, { deadline: now() + minutes * MINUTE })
      queue = [...new Set(asks.flatMap(({ text }) => mentions(text, room.members)))]
      for (const id of queue) failures[id] = 0
    }
    const call = (list) => {
      hold = list; until = Date.now() + patience
      for (const id of list) begin(id, { leftMs: left() }, (_, text) => {
        last[id] = turns
        for (const other of text ? mentions(text, room.members) : []) if (other !== id && !queue.includes(other)) queue.push(other)
      })
    }
    if (ask) take(ask)
    // 最初の意見は互いに見ずに出す。引きずられないし、同時に動くので早い。
    if (left() > 0 && ids.every((id) => !(id in state.seen))) { const first = queue.length ? queue : ids; queue = []; call(first) }
    while (!signal?.aborted) {
      const event = pending()
      if (event) take(event) // 口を挟まれたら、残りの順番は捨てて新しい発言から始める
      if (left() <= 0) return '時間になりました'
      if (turns >= MAX_TURNS) return `発言が${MAX_TURNS}回に達しました`
      if (hold.some((id) => busy.has(id)) && Date.now() < until) { await wait(until - Date.now()); continue }
      const active = ids.filter((id) => (failures[id] || 0) < 2)
      const all = events(room)
      const free = active.filter((id) => !busy.has(id) && hasNews(id, all)).sort((a, b) => last[a] - last[b])
      if (!free.length) {
        if (busy.size) { await wait(1000); continue }
        return active.length ? '全員が意見を出し切りました' : '参加者が続けて失敗しました'
      }
      queue = queue.filter((id) => active.includes(id))
      const named = queue.find((id) => free.includes(id))
      // 名指しの応酬は2回まで。次は、いちばん長く話していない人に回す。
      const id = named && (event || pulled < 2) ? named : free[0]
      pulled = id === named ? pulled + 1 : 0
      queue = queue.filter((other) => other !== id)
      call([id])
    }
    return '止めました'
  }
  // 話しかけの人を少しだけ待ち、それでも終わらなければ切り上げてもらう。
  const settle = async () => {
    const until = Date.now() + grace
    while (busy.size && Date.now() < until && !signal?.aborted) await wait(until - Date.now())
    for (const { stop } of busy.values()) stop()
    await Promise.all([...busy.values()].map(({ done }) => done))
  }
  // 失敗していた人にも、もう一度だけ聞く。1人も答えなければ、結論が出たことにはしない。
  const conclude = async () => {
    await settle()
    if (signal?.aborted) return
    const from = events(room).length
    append(room, { kind: 'phase', phase: 'closing' })
    await Promise.all(ids.map((id) => begin(id, { closing: true, leftMs: 0 })))
    if (signal?.aborted) return
    const given = new Set(events(room).filter((event) => (event.final || event.kind === 'pass') && event.seq >= from).map((event) => event.from))
    missing = room.members.filter((seat) => !given.has(seat.id)).map((seat) => seat.name)
    concluded = given.size > 0
    if (!concluded) reason = '参加者の誰からも返事がありませんでした'
    updateRoom(room, { concluded, deadline: null, ...(concluded ? { concludedAt: now() } : {}) })
  }
  // 結論のあとの質問。時間は取らず、聞かれた人と、その人が名指しした人だけが答える。
  const follow = async (first) => {
    let queue = [], limit = 0, seq = first.seq
    const from = events(room).length, asked = new Set()
    const add = ({ asks }) => {
      for (const ask of asks) {
        const named = mentions(ask.text, room.members)
        // 質問を読んだうえで話し終えている人には、聞き直さない。
        for (const id of named.length ? named : ids) if (!queue.includes(id) && (state.seen[id] ?? -1) < ask.seq) queue.push(id)
      }
      limit += Math.max(FOLLOW_TURNS, queue.length)
    }
    add(first)
    for (let n = 0; !signal?.aborted; n++) {
      const more = pending(seq)
      if (more?.minutes) break // 議論し直しの頼みは、ここでは受けずに戻る
      if (more) { add(more); seq = more.seq }
      if (!queue.length || n >= limit) break
      const id = queue.shift()
      asked.add(id)
      await begin(id, { leftMs: null }, (_, text) => { for (const other of text ? mentions(text, room.members) : []) if (other !== id && !queue.includes(other)) queue.push(other) })
    }
    if (!signal?.aborted) handled(seq) // 答え終えてから印を付ける。途中で落ちても質問が消えない
    const silent = [...asked].filter((id) => !events(room).some((event) => event.seq >= from && event.from === id && ['message', 'pass'].includes(event.kind)))
    missing = silent.map((id) => nameOf(room, id))
    return asked.size && silent.length === asked.size ? '質問に誰からも返事がありませんでした' : '質問への答えが出ました'
  }

  try {
    for (let ask = pending(); (ask || resume) && !signal?.aborted; ask = pending()) {
      if (!resume && loadDir(room.dir).concluded && !ask.minutes) { reason = await follow(ask); continue }
      if (resume) append(room, { kind: 'clock', text: '止まっていた議論を再開しました' })
      reason = await discuss(resume ? null : ask)
      resume = false
      await conclude()
    }
    if (signal?.aborted) {
      await settle()
      reason = '止めました'; concluded = false
      updateRoom(room, { deadline: null }); handled(pending()?.seq ?? state.handled)
    }
    if (reason) append(room, { kind: 'settled', reason, ...(missing.length ? { missing } : {}) })
  } catch (error) {
    for (const { stop } of busy.values()) stop()
    append(room, { kind: 'error', from: 'engine', text: error.message })
    throw error
  } finally { unlock() }
  // 鍵を外す直前に届いた発言を取りこぼさない。
  if (!signal?.aborted && pending()) {
    const more = await runEngine(room, { speak, signal, now, patience, grace })
    if (more) return { ...more, since: start, concluded: concluded || more.concluded }
  }
  return { reason, since: start, concluded, missing }
}

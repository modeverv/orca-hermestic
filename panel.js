import { markdown } from './lib/markdown.js'
import { fill, PROMPTS, ROLES, valuesFor, VARIABLES } from './lib/prompts.mjs'
import { buildSeats as build, ENGINES, formatLineup, MAX_SEATS, parseLineup as parse, PRESETS, resolveModel } from './lib/seats.mjs'

const $ = (id) => document.getElementById(id)
const orca = window.orca
const ask = (name, input) => orca.plugin.request(name, input)
const HUES = [215, 145, 25, 285, 350, 175, 60, 245]
const make = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text ?? '' }, props)

let setup = { engines: Object.keys(ENGINES), models: {}, place: {} }
let config = { now: { prompts: PROMPTS, roles: ROLES, chair: '' }, defaults: { prompts: PROMPTS, roles: ROLES, chair: '' } }
let draft = null // 設定画面の書きかけ
const buildSeats = (specs, keep) => build(specs, keep, config.now.roles)
const parseLineup = (line, keep) => parse(line, keep, config.now.roles)
let seats = parseLineup(PRESETS[0].line)
let minutes = 10
let chairModel = ''
let saved = []
let current = null // 表示中の部屋
let next = 0
let pick = 0
let starting = false

const notice = (error) => { $('notice').hidden = !error; $('notice').textContent = error ? error.message || String(error) : '' }
const guard = (work) => async (event) => { event?.preventDefault?.(); try { notice(null); await work(event) } catch (error) { notice(error) } }
const colorOf = (id) => {
  if (id === 'human') return 'var(--orca-foreground)'
  if (id === 'chair' || id === '議長') return 'var(--orca-muted-foreground)'
  const at = current?.members.findIndex((seat) => seat.id === id) ?? -1
  return at < 0 ? null : seatColor(at)
}
const seatColor = (at) => `light-dark(hsl(${HUES[at]} 70% 36%), hsl(${HUES[at]} 75% 70%))`
const syncScheme = () => { document.documentElement.style.colorScheme = document.documentElement.classList.contains('dark') ? 'dark' : 'light' }
syncScheme(); orca.on('theme', syncScheme)

// ---- 新しい議題
function drawSeats(fromLine = false) {
  if (!fromLine) $('lineup').value = formatLineup(seats)
  $('lineupError').hidden = true
  $('start').disabled = starting
  $('seats').replaceChildren(...seats.map((seat, at) => {
    const row = make('li')
    const name = make('b', '@' + seat.id, { title: seat.name }); name.style.setProperty('--who', seatColor(at))
    const model = make('select', '', { ariaLabel: seat.id + ' のモデル' })
    const options = [{ value: seat.engine + ':', label: ENGINES[seat.engine] + '（標準）' }, ...(setup.models[seat.engine] || []).map(({ id, label }) => ({ value: seat.engine + ':' + id, label }))]
    if (seat.model && !options.some(({ value }) => value === `${seat.engine}:${seat.model}`)) options.push({ value: `${seat.engine}:${seat.model}`, label: seat.model })
    for (const { value, label } of options) model.append(make('option', label, { value }))
    model.value = `${seat.engine}:${seat.model || ''}`
    model.onchange = () => rebuild(seats.map((item, n) => n === at ? { ...item, ...resolveModel(model.value) } : item))
    const role = make('input', '', { value: seat.role, ariaLabel: seat.id + ' の役割', title: '候補から選ぶか、自由に書けます' })
    role.setAttribute('list', 'roles')
    role.onfocus = () => { role.placeholder = role.value; role.value = '' } // 候補を全部見せる
    role.onblur = () => { role.value = role.value.trim() || role.placeholder; seat.role = role.value }
    role.oninput = () => { if (role.value.trim()) seat.role = role.value.trim() }
    const remove = make('button', '×', { type: 'button', ariaLabel: seat.id + ' を外す', disabled: seats.length === 1 })
    remove.onclick = () => rebuild(seats.filter((_, n) => n !== at))
    row.append(name, model, role, remove)
    return row
  }))
  for (const button of $('add').children) button.disabled = seats.length >= MAX_SEATS
}
const rebuild = (specs) => { seats = buildSeats(specs); drawSeats() }
const applyLine = (line) => { seats = parseLineup(line); drawSeats() }
$('lineup').oninput = () => {
  try { seats = parseLineup($('lineup').value, seats); drawSeats(true) }
  catch (error) { $('lineupError').textContent = error.message; $('lineupError').hidden = false; $('start').disabled = true }
}
function drawPresets() {
  const chip = (name, apply, remove) => {
    const button = make('button', name, { type: 'button', title: remove ? '右クリックで消す' : '' })
    button.onclick = apply
    if (remove) button.oncontextmenu = guard(remove)
    return button
  }
  $('presets').replaceChildren(
    ...PRESETS.filter(({ line }) => parseLineup(line).every((seat) => setup.engines.includes(seat.engine))).map(({ name, line }) => chip(name, () => applyLine(line))),
    ...saved.map((preset) => chip('★ ' + preset.name, () => rebuild(preset.seats), async () => { saved = saved.filter((item) => item !== preset); await orca.storage.set('presets', saved); drawPresets() })))
}
function drawMinutes() {
  const custom = make('input', '', { type: 'number', min: 1, max: 180, placeholder: '分', ariaLabel: '時間を分で指定', value: [3, 5, 10, 20, 30].includes(minutes) ? '' : minutes })
  custom.oninput = () => { if (Number(custom.value) > 0) { minutes = Number(custom.value); for (const button of $('minutes').querySelectorAll('button')) button.ariaPressed = 'false' } }
  $('minutes').replaceChildren(...[3, 5, 10, 20, 30].map((value) => {
    const button = make('button', value + '分', { type: 'button', ariaPressed: String(value === minutes) })
    button.onclick = () => { minutes = value; drawMinutes() }
    return button
  }), custom)
}
$('add').append(...['opus', 'sonnet', 'haiku', 'fable', 'codex', 'agy'].map((key) => {
  const button = make('button', '＋' + key, { type: 'button' })
  button.onclick = guard(() => rebuild([...seats, resolveModel(key)]))
  return button
}))
const drawRoleOptions = () => $('roles').replaceChildren(...config.now.roles.map(({ label, text }) => make('option', text, { value: label })))
$('savePreset').onclick = guard(async () => {
  const name = $('presetName').value.trim()
  if (!name) throw new Error('編成の名前を入れてください')
  saved = [...saved.filter((item) => item.name !== name), { name, seats: seats.map(({ engine, model, role }) => ({ engine, model, role })) }]
  await orca.storage.set('presets', saved)
  $('presetName').value = ''; drawPresets()
})
$('setup').onsubmit = guard(async () => {
  if (!$('topic').value.trim()) throw new Error('議題を書いてください')
  starting = $('start').disabled = true; $('start').textContent = '議長を呼んでいます…'
  try {
    const { id } = await orca.plugin.request('start', { topic: $('topic').value, seats: seats.map(({ engine, model, role }) => ({ engine, model, role })), minutes, chairModel: $('chairModel').value || null }, { timeoutMs: 90_000 })
    await orca.storage.set('last', { minutes, seats: seats.map(({ engine, model, role }) => ({ engine, model, role })), chairModel: $('chairModel').value })
    $('topic').value = ''
    go('room'); await show(id)
  } finally { starting = $('start').disabled = false; $('start').textContent = '合議を始める' }
})
// 1行の欄でEnterを押しても、合議を始めない。日本語の変換を決めるEnterには触らない。
$('setup').onkeydown = (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.target.tagName !== 'INPUT') return
  event.preventDefault()
  if (event.target.id === 'presetName') $('savePreset').click()
}
// ---- 画面の切り替え
let view = ''
function go(name) {
  view = name
  for (const [id, box] of [['room', 'roomView'], ['setup', 'setup'], ['settings', 'settings']]) {
    $(box).hidden = id !== name; $('tab-' + id).ariaSelected = String(id === name)
  }
  notice(null)
}

async function showSetup() {
  go('setup')
  drawSeats(); drawPresets(); drawMinutes()
  setup = await ask('setup')
  $('place').textContent = setup.place.error || `「${setup.place.name}」で始めます。記録と成果物は hermestic フォルダに残ります。`
  const chosen = $('chairModel').value || chairModel
  $('chairModel').replaceChildren(make('option', 'Claude（標準）', { value: '' }), ...(setup.models.claude || []).map(({ id, label }) => make('option', label, { value: id })))
  $('chairModel').value = chosen; chairModel = ''
  drawSeats(); drawPresets()
}

// ---- 設定
const SECTIONS = [
  { key: 'base', title: '基本プロンプト', note: '参加者に最初に渡す。立場と調べ方', rows: 14 },
  { key: 'turn', title: '発言のきまり', note: '毎回の発言に付ける', rows: 10 },
  { key: 'closing', title: '最終見解のきまり', note: '時間が来たときに渡す', rows: 5 },
  { key: 'chair', title: '議長の手引き', note: '進め方と成果物の作り方。新しい議題から効く', rows: 18 }
]
const pickText = (from, key) => key === 'chair' ? from.chair : from.prompts[key]
const putText = (key, text) => { if (key === 'chair') draft.chair = text; else draft.prompts[key] = text }
const changed = () => JSON.stringify(draft) !== JSON.stringify(config.now)
function mark() {
  $('save').disabled = $('discard').disabled = !changed()
  if (changed()) $('saved').textContent = '保存していない変更があります'
}
function drawSettings() {
  const open = new Set([...document.querySelectorAll('#prompts details[open]')].map((node) => node.dataset.key))
  $('prompts').replaceChildren(...SECTIONS.map(({ key, title, note, rows }) => {
    const box = make('details', '', { open: open.size ? open.has(key) : key === 'base' }); box.dataset.key = key
    const head = make('summary', title + ' '); const hint = make('em'); head.append(hint)
    const label = () => { hint.textContent = pickText(draft, key) === pickText(config.defaults, key) ? note : note + '（変更あり）' }
    const area = make('textarea', '', { value: pickText(draft, key), rows, ariaLabel: title, spellcheck: false })
    const preview = make('pre', '', { hidden: true })
    const redraw = () => { label(); mark(); if (!preview.hidden) preview.textContent = fill(area.value, valuesFor(seats, seats[0], draft.roles, 7)) }
    area.oninput = () => { putText(key, area.value); redraw() }
    const chips = make('div', '', { className: 'chips' })
    for (const name of VARIABLES[key] || []) {
      const chip = make('button', `{${name}}`, { type: 'button', title: 'カーソルの位置に入れる' })
      chip.onclick = () => { area.setRangeText(`{${name}}`, area.selectionStart, area.selectionEnd, 'end'); area.focus(); area.oninput() }
      chips.append(chip)
    }
    if (key !== 'chair') {
      const look = make('button', '仕上がりを見る', { type: 'button', ariaPressed: 'false' })
      look.onclick = () => { preview.hidden = !preview.hidden; look.ariaPressed = String(!preview.hidden); redraw() }
      chips.append(look)
    }
    const reset = make('button', '初期値に戻す', { type: 'button' })
    reset.onclick = () => { area.value = pickText(config.defaults, key); area.oninput() }
    chips.append(reset)
    box.append(head, area, chips, preview); label()
    return box
  }))
  drawRoleList(); mark()
}
function drawRoleList() {
  $('roleList').replaceChildren(...draft.roles.map((role, at) => {
    const row = make('li')
    const label = make('input', '', { value: role.label, ariaLabel: '役割の名前' }); label.oninput = () => { role.label = label.value; mark() }
    const text = make('textarea', '', { value: role.text, rows: 2, ariaLabel: role.label + ' の説明' }); text.oninput = () => { role.text = text.value; mark() }
    const remove = make('button', '×', { type: 'button', ariaLabel: role.label + ' を消す' }); remove.onclick = () => { draft.roles.splice(at, 1); drawRoleList(); mark() }
    row.append(label, text, remove); return row
  }))
}
$('addRole').onclick = () => { draft.roles.push({ label: '', text: '' }); drawRoleList(); mark(); $('roleList').lastElementChild.querySelector('input').focus() }
$('resetRoles').onclick = () => { draft.roles = structuredClone(config.defaults.roles); drawRoleList(); mark() }
$('discard').onclick = () => { draft = structuredClone(config.now); $('saved').textContent = ''; drawSettings() }
$('settings').onsubmit = guard(async () => {
  config = await ask('saveSettings', draft)
  draft = structuredClone(config.now)
  drawSettings(); drawRoleOptions(); $('saved').textContent = '保存しました'
})
$('settings').onkeydown = (event) => { if (event.key === 's' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); $('settings').requestSubmit() } }
async function showSettings() {
  go('settings')
  if (draft && changed()) return
  config = await ask('settings'); draft = structuredClone(config.now); $('saved').textContent = ''
  drawSettings(); drawRoleOptions()
}

// ---- 部屋
const nameOf = (id) => ({ human: 'あなた', chair: '議長', engine: '進行役' })[id] || current.members.find((seat) => seat.id === id)?.name || id
const time = (at) => new Date(at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
function drawEvent(event) {
  const line = (text, bad) => make('li', text, { className: 'line' + (bad ? ' bad' : '') })
  if (event.kind === 'pass') return line(nameOf(event.from) + '：追加なし')
  if (event.kind === 'error') return line(`${nameOf(event.from)}：${event.text}`, true)
  if (event.kind === 'cut') return line(nameOf(event.from) + '：時間切れで打ち切り')
  if (event.kind === 'phase') return line('── 最終見解 ──')
  if (event.kind === 'settled') return line(event.reason === '止めました' ? '止めました' : `${event.reason}。${event.missing ? `最終見解なし：${event.missing.join('、')}。` : ''}議長に戻しました`)
  if (event.kind === 'clock') return line(event.text)
  if (event.kind === 'nudge') return line('見張り：' + event.text)
  if (event.kind === 'seats') return line('席を変えました：' + event.text)
  if (event.kind === 'result') return line('成果物ができました')
  if (event.kind !== 'message') return null
  const item = make('li', '', { className: (event.final ? 'final ' : '') + (event.from === 'human' ? 'human' : '') })
  item.style.setProperty('--who', colorOf(event.from) || 'var(--orca-muted-foreground)')
  const who = make('div', '', { className: 'who' })
  const role = current.members.find((seat) => seat.id === event.from)?.role
  who.append(make('b', nameOf(event.from)), make('span', [event.topic && '議題', role, event.final && '最終見解', time(event.at)].filter(Boolean).join('・')))
  const body = make('div', '', { className: 'body' }); body.append(markdown(event.text, colorOf))
  item.append(who, body)
  return item
}
function drawHead() {
  const room = current
  $('title').textContent = room.topic
  $('members').replaceChildren(...room.members.map((seat, at) => {
    const chip = make('span', '', { className: room.speaking.some(({ id }) => id === seat.id) ? 'live' : '', title: seat.model || '標準のモデル' })
    const name = make('b', '@' + seat.id); name.style.setProperty('--who', seatColor(at))
    chip.append(name, ' ' + seat.role); return chip
  }))
  for (const id of ['wrap', 'more']) $(id).hidden = !(room.running && room.deadline && !room.closing)
  $('stop').hidden = !room.running && (room.stopped || Boolean(room.finishedAt))
  $('result').hidden = !room.finishedAt
  drawClock()
}
function drawClock() {
  if (!current) return
  const room = current
  const left = room.deadline ? Math.max(0, room.deadline - Date.now()) : 0
  $('clock').hidden = !(room.running && room.deadline)
  $('bar').value = Math.min(1, 1 - left / (room.minutes * 60_000))
  $('left').textContent = `残り ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`
  const talking = room.speaking.map(({ id, at }) => `${nameOf(id)}（${Math.round((Date.now() - at) / 1000)}秒）`).join('、')
  $('status').textContent = room.running ? (room.closing ? '最終見解をまとめています' : '考え中') + (talking ? '：' + talking : '')
    : room.stopped ? '止めました。続けるときは議長に伝えてください' : room.finishedAt ? '終わりました' : room.concluded ? '議長が成果物を書いています' : room.started ? '議長の番です' : '議長が論点を整理しています'
}
setInterval(drawClock, 1000)
const nearEnd = () => $('log').scrollHeight - $('log').scrollTop - $('log').clientHeight < 60
const toEnd = () => { $('log').scrollTop = $('log').scrollHeight; $('latest').hidden = true }
$('latest').onclick = toEnd
$('log').onscroll = () => { if (nearEnd()) $('latest').hidden = true }
let loading = Promise.resolve()
const refresh = () => (loading = loading.then(async () => {
  if (!current) return
  const { id } = current
  const answer = await ask('room', { id, since: next })
  if (current?.id !== id) return
  current = answer.room
  const follow = nearEnd()
  for (const event of answer.events) { const node = drawEvent(event); if (node) $('log').append(node); next = event.seq + 1 }
  drawHead()
  if (answer.events.length) follow ? toEnd() : ($('latest').hidden = false)
}).catch(notice))
async function show(id) {
  const mine = ++pick
  const { room } = await ask('room', { id, since: 1e9 })
  if (mine !== pick) return
  current = room; next = 0
  $('log').replaceChildren(); $('room').hidden = false; $('empty').hidden = true
  await refresh(); toEnd(); await drawRooms()
}
async function drawRooms() {
  const rooms = await ask('rooms')
  $('rooms').replaceChildren(make('option', rooms.length ? '議題を選ぶ' : 'まだ議題がありません', { value: '', disabled: true }),
    ...rooms.map((room) => make('option', (room.running ? '● ' : room.finishedAt ? '✓ ' : '') + room.topic.replace(/\s+/g, ' ').slice(0, 40), { value: room.id })))
  $('rooms').value = current?.id || ''
  return rooms
}
$('rooms').onchange = guard(() => show($('rooms').value))
$('tab-setup').onclick = guard(showSetup)
$('tab-settings').onclick = guard(showSettings)
$('tab-room').onclick = guard(() => { go('room'); if (current) return refresh().then(toEnd); $('empty').hidden = $('rooms').options.length > 1 })
$('wrap').onclick = guard(() => ask('time', { id: current.id, value: '0' }))
$('more').onclick = guard(() => ask('time', { id: current.id, value: '+5' }))
$('stop').onclick = guard(() => ask('stop', { id: current.id }))
$('result').onclick = guard(() => ask('result', { id: current.id }))
orca.plugin.on('changed', ({ id, fresh }) => {
  // 議長が新しい議題を始めたら議事に映す。書きかけの議題や設定からは勝手に離れない。
  if (fresh && id !== current?.id) { if (view === 'setup' && !$('topic').value.trim()) go('room'); show(id).catch(notice) }
  else if (id === current?.id) refresh()
  drawRooms().catch(notice)
})

await ask('settings').then((value) => { config = value }).catch(notice)
drawRoleOptions()
const last = await orca.storage.get('last').catch(() => null)
saved = (await orca.storage.get('presets').catch(() => null)) || []
if (last) { minutes = last.minutes || 10; chairModel = last.chairModel || ''; try { seats = buildSeats(last.seats) } catch {} }
const rooms = await drawRooms().catch((error) => { notice(error); return [] })
const live = rooms.find((room) => room.running) || rooms.find((room) => !room.finishedAt && !room.stopped)
if (live) go('room')
await (live ? show(live.id) : showSetup()).catch(notice)

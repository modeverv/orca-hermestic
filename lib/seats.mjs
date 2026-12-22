// 席の編成。「opus x3, agy x2」のような1行から席を作る。パネルからも読むので、Node専用の機能は使わない。
import { ROLES } from './prompts.mjs'

export const MAX_SEATS = 8
export const ENGINES = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' }
const FAMILIES = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' }
const ALIASES = { gpt: 'codex', openai: 'codex', gemini: 'agy', antigravity: 'agy' }

export const PRESETS = [
  { name: '3社', line: 'codex, claude, agy' },
  { name: 'Opus×3＋agy×2', line: 'opus x3, agy x2' },
  { name: '軽く速く', line: 'haiku x2, codex' },
  { name: '2人で討論', line: 'opus = 広げる, codex = 反対する' }
]

export function resolveModel(raw) {
  const text = raw.trim().replace(/^@/, '')
  const key = text.toLowerCase()
  const [head, ...tail] = text.split(':')
  const engine = ALIASES[head.toLowerCase()] || head.toLowerCase()
  if (tail.length && ENGINES[engine]) return { engine, model: tail.join(':').trim() || null }
  if (FAMILIES[key]) return { engine: 'claude', model: key }
  if (ENGINES[engine]) return { engine, model: null }
  if (key.startsWith('claude-')) return { engine: 'claude', model: text }
  if (/^(gpt-|o\d)/.test(key)) return { engine: 'codex', model: text }
  if (key.startsWith('gemini-')) return { engine: 'agy', model: text }
  throw new Error(`「${text}」は分かりません。opus / sonnet / haiku / fable / codex / agy か、codex:モデル名 の形で書いてください`)
}
const baseOf = ({ engine, model }) => (engine === 'claude' && Object.keys(FAMILIES).find((family) => model?.toLowerCase().includes(family))) || engine

// 呼び名（@opus1 など）と、重ならない役割を付ける。keepに同じ呼び名があれば役割を引き継ぐ。
export function buildSeats(specs, keep = [], roles = ROLES) {
  if (!specs.length) throw new Error('参加者がいません')
  if (specs.length > MAX_SEATS) throw new Error(`参加者は${MAX_SEATS}人までです（いま${specs.length}人）`)
  const totals = {}, seen = {}
  for (const spec of specs) totals[baseOf(spec)] = (totals[baseOf(spec)] || 0) + 1
  const named = specs.map((spec) => {
    const base = baseOf(spec)
    const n = totals[base] > 1 ? (seen[base] = (seen[base] || 0) + 1) : ''
    const id = base + n
    return { id, base, engine: spec.engine, model: spec.model || null, name: (FAMILIES[base] || ENGINES[base]) + (n && ' ' + n), role: spec.role || keep.find((seat) => seat.id === id)?.role || null }
  })
  const used = new Set(named.map((seat) => seat.role))
  const free = roles.map((role) => role.label).filter((label) => !used.has(label))
  return named.map((seat) => ({ ...seat, role: seat.role || free.shift() || roles[0].label }))
}

export function parseLineup(line, keep, roles) {
  const specs = line.split(/[,、，\n]+/).map((part) => part.trim()).filter(Boolean).flatMap((part) => {
    const [who, roles = ''] = part.split(/\s*[=＝]\s*/)
    const hit = who.trim().match(/^(.+?)(?:\s*[*×]\s*(\d+)|\s+[x✕ｘ]\s*(\d+))?$/i)
    const count = Number(hit[2] || hit[3] || 1)
    if (count < 1 || count > MAX_SEATS) throw new Error(`人数は1〜${MAX_SEATS}で書いてください`)
    const model = resolveModel(hit[1])
    const list = roles.split(/[/／]/).map((role) => role.trim())
    return Array.from({ length: count }, (_, n) => ({ ...model, role: list[n] || (list.length === 1 ? list[0] : '') || null }))
  })
  return buildSeats(specs, keep, roles)
}
const shortOf = ({ engine, model }) => !model ? engine : FAMILIES[model] ? model : `${engine}:${model}`
export function formatLineup(seats) {
  const groups = []
  for (const seat of seats) {
    const short = shortOf(seat)
    if (groups.at(-1)?.short === short) groups.at(-1).count++
    else groups.push({ short, count: 1 })
  }
  return groups.map(({ short, count }) => count > 1 ? `${short} x${count}` : short).join(', ')
}

// @opus2 は1人、@opus はOpus全員、@claude はClaude系全員、@all は全員。
export function mentions(text, seats) {
  if (/@(all(?![a-z\d])|全員|みんな)/i.test(text)) return seats.map((seat) => seat.id)
  const found = new Set()
  for (const [, raw] of text.matchAll(/(?<![\w.])@([a-z]+\d*)/gi)) {
    const key = ALIASES[raw.toLowerCase()] || raw.toLowerCase()
    const exact = seats.filter((seat) => seat.id === key)
    const group = exact.length ? exact : seats.filter((seat) => seat.base === key)
    for (const seat of group.length ? group : seats.filter((seat) => seat.engine === key)) found.add(seat.id)
  }
  return [...found]
}

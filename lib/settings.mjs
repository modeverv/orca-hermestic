// 設定は1つのファイルに、初期値から変えた所だけを残す。討論中も毎回読むので、保存した次の発言から効く。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROMPTS, ROLES } from './prompts.mjs'
import { HOME } from './room.mjs'

const FILE = join(HOME, 'settings.json')
export const GUIDE = join(HOME, 'CHAIR.md')
// 起動時に読んでおく。議論の途中でプラグインが更新されると、このフォルダは消える。
const CHAIR = readFileSync(fileURLToPath(new URL('../CHAIR.md', import.meta.url)), 'utf8')
export const defaults = () => ({ prompts: { ...PROMPTS }, roles: ROLES, chair: CHAIR })

export function loadSettings() {
  const base = defaults()
  let own = {}
  try { if (existsSync(FILE)) own = JSON.parse(readFileSync(FILE, 'utf8')) } catch {}
  return { prompts: { ...base.prompts, ...own.prompts }, roles: own.roles?.length ? own.roles : base.roles, chair: own.chair || base.chair }
}
export function saveSettings({ prompts, roles, chair }) {
  const base = defaults()
  for (const key of Object.keys(PROMPTS)) if (typeof prompts?.[key] !== 'string' || !prompts[key].trim()) throw new Error('空のプロンプトは保存できません')
  const list = (roles || []).map(({ label, text }) => ({ label: String(label || '').trim(), text: String(text || '').trim() })).filter(({ label }) => label)
  if (!list.length) throw new Error('役割を1つ以上残してください')
  if (new Set(list.map(({ label }) => label)).size !== list.length) throw new Error('同じ名前の役割があります')
  if (!chair?.trim()) throw new Error('議長の手引きは空にできません')
  const own = { prompts: Object.fromEntries(Object.keys(PROMPTS).filter((key) => prompts[key] !== base.prompts[key]).map((key) => [key, prompts[key]])) }
  if (JSON.stringify(list) !== JSON.stringify(base.roles)) own.roles = list
  if (chair !== base.chair) own.chair = chair
  mkdirSync(HOME, { recursive: true })
  writeFileSync(FILE + '.tmp', JSON.stringify(own, null, 2) + '\n')
  renameSync(FILE + '.tmp', FILE)
  writeGuide()
  return loadSettings()
}
export const writeGuide = () => { mkdirSync(HOME, { recursive: true }); writeFileSync(GUIDE, loadSettings().chair) }

// 参加者のCLI。どれもタブを開かず、調べるだけの権限で1回ずつ動かし、会話の続きはセッションIDでつなぐ。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { HOME } from './room.mjs'

const home = homedir()
export const PATH = [join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH || '/usr/bin:/bin'].join(':')
const has = (bin) => PATH.split(':').some((dir) => existsSync(join(dir, bin)))

const BIN = { codex: 'codex', claude: 'claude', agy: 'agy' }
export const available = () => Object.keys(BIN).filter((id) => has(BIN[id]) && (id === 'codex' || process.platform === 'darwin'))

const TOOLS = 'Read,Grep,Glob,Bash,WebSearch,WebFetch'

// 調べることは止めず、変えることだけをOSの側で止める。止めるのは、ホーム以下への書き込み、鍵の読み取り、ほかのアプリの操作。
function sandbox() {
  mkdirSync(HOME, { recursive: true })
  const file = join(HOME, 'readonly.sb')
  const at = (...paths) => paths.map((path) => `(subpath ${JSON.stringify(path.startsWith('/') ? path : join(home, path))})`).join(' ')
  // CLIが自分の会話を保存する場所だけは書けるようにする。
  const own = ['.gemini', '.claude', 'Library/Caches', 'Library/Logs', ...(process.env.CLAUDE_CONFIG_DIR ? [process.env.CLAUDE_CONFIG_DIR] : [])]
  const rules = `(version 1)
(allow default)
(deny file-write* ${at(home)})
(allow file-write* ${at(...own)} (regex #"^${home.replaceAll('.', '\\.')}/\\.claude\\.json"))
(deny file-read* ${at('.ssh', '.aws', '.gnupg', '.config/gh', '.hermes/credentials', '.hermes/auth.json')})
(deny appleevent-send)
`
  // 同時に起動する人が書きかけを読まないよう、違うときだけ入れ替える。
  if (!existsSync(file) || readFileSync(file, 'utf8') !== rules) {
    const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`
    writeFileSync(temp, rules); renameSync(temp, file)
  }
  return file
}
const boxed = (argv) => process.platform === 'darwin' ? ['sandbox-exec', '-f', sandbox(), ...argv] : argv

export function command({ engine, model }, session, prompt) {
  if (engine === 'claude') return {
    argv: boxed(['claude', '-p', '--safe-mode', '--strict-mcp-config', `--tools=${TOOLS}`, `--allowedTools=${TOOLS}`, '--output-format=json', ...(model ? [`--model=${model}`] : []), ...(session ? [`--resume=${session}`] : [])]),
    input: prompt
  }
  const pick = model ? ['--model', model] : []
  if (engine === 'codex') return {
    argv: session
      ? ['codex', 'exec', 'resume', session, '--json', '--skip-git-repo-check', '-c', 'web_search="live"', '-c', 'sandbox_mode="read-only"', ...pick, '-']
      : ['codex', 'exec', '--json', '--skip-git-repo-check', '-c', 'web_search="live"', '-s', 'read-only', ...pick, '-'],
    input: prompt
  }
  return {
    argv: boxed(['agy', '--no-server', '--output-format', 'json', ...pick, ...(session ? ['--conversation', session] : []), '-p', prompt]),
    input: ''
  }
}

export function parse(id, stdout) {
  if (id === 'codex') {
    let session, text, error
    for (const line of stdout.split('\n')) {
      let event
      try { event = JSON.parse(line) } catch { continue }
      if (event.type === 'thread.started') session = event.thread_id
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') text = event.item.text
      if (event.type === 'turn.failed' || event.type === 'error') error = event.error?.message || event.message
    }
    return { session, text, error: text ? undefined : error }
  }
  let out
  try { out = JSON.parse(stdout.slice(stdout.indexOf('{'))) } catch { return { error: stdout.trim().slice(0, 300) || '出力がありません' } }
  if (id === 'claude') return { session: out.session_id, text: out.is_error ? undefined : out.result, error: out.is_error ? String(out.result || out.subtype) : undefined }
  return { session: out.conversation_id, text: out.status === 'SUCCESS' ? out.response : undefined, error: out.status === 'SUCCESS' ? undefined : String(out.error || out.status) }
}

export function speak(seat, { session, prompt, cwd, timeoutMs = 6 * 60_000, signal }) {
  const { argv, input } = command(seat, session, prompt)
  // 議長のタブの状態表示を参加者が上書きしないよう、Orcaの目印は渡さない。
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_') && !['CLAUDECODE', 'ELECTRON_RUN_AS_NODE'].includes(key)))
  env.PATH = PATH
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', why
    const stop = (reason) => {
      why = reason
      try { process.kill(-child.pid, 'SIGTERM') } catch {}
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }, 3000).unref()
    }
    const onAbort = () => stop('中断しました')
    const timer = setTimeout(() => stop(`${Math.round(timeoutMs / 60_000)}分以内に返事がありませんでした`), timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (data) => { stdout += data })
    child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-2000) })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', (error) => { why = error.message })
    child.on('close', () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (why) return resolve({ error: why })
      const out = parse(seat.engine, stdout)
      if (!out.text && !out.error) out.error = stderr.trim().slice(-300) || '返事が空でした'
      resolve(out)
    })
  })
}

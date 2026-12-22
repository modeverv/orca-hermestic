// 見張り役。AIではなく決まった規則で、止まった討論を起こし、番を忘れた議長に声をかける。
import { checkResult, enginePid, events, loadState } from './room.mjs'

const MINUTE = 60_000
export const NUDGES = 3
const WAIT = [1, 3, 6].map((minutes) => minutes * MINUTE) // 声をかけるたびに間を空ける
const SETTLE = 10_000 // 起動したばかりの進行役を、止まったと思わない
const RECENT = 6 * 60 * MINUTE // 古い議題は起こさない

export function facts(room) {
  const all = events(room)
  const asked = all.findLast((event) => event.ask)
  const tail = all.findLast((event) => event.kind !== 'nudge')
  const running = Boolean(enginePid(room))
  const stopped = Boolean(room.stoppedAt) || tail?.kind === 'settled' && tail.reason === '止めました'
  // 進行役がいないのに、議論の途中か、答えていない発言が残っている。
  const unfinished = Boolean(room.deadline && !room.concluded) || (asked?.seq ?? -1) > loadState(room).handled
  return {
    running, stopped, crashed: !running && !stopped && unfinished, started: Boolean(asked),
    restarts: all.filter((event) => event.restart && event.seq > (asked?.seq ?? -1)).length,
    last: tail?.at || room.createdAt, nudges: all.filter((event) => event.kind === 'nudge' && event.at > (tail?.at || 0)),
    owes: Boolean(room.concluded && (room.concludedAt || 0) > (room.finishedAt || 0)), session: room.chairSession,
    unsent: room.unsent || null,
    draft: room.concluded && !checkResult(room)
  }
}

// chair は議長のチャットの状態（working / blocked / waiting / done / null）。
export function decide(fact, chair, now = Date.now()) {
  if (fact.running || fact.stopped || now - fact.last > RECENT) return null
  const told = fact.nudges.some((nudge) => nudge.tell)
  if (fact.crashed) return now - fact.last < SETTLE || told ? null : fact.restarts < NUDGES ? { do: 'restart' } : { do: 'tell', text: `議論が${NUDGES}回続けて止まりました。パネルのエラーを見てください` }
  if (!fact.session) return null
  const need = fact.unsent ? fact.unsent : !fact.started ? '論点を出して議論を始めてください'
    : fact.owes ? (fact.draft ? 'result.html はできているので、finish で閉じてください' : '成果物の result.html を書いて、finish で閉じてください') : null
  if (!need || chair === 'working') return null
  if (chair === 'blocked' || chair === 'waiting') return told ? null : { do: 'tell', text: '議長があなたの返事か許可を待っています' }
  const calls = fact.nudges.filter((nudge) => !nudge.tell)
  if (now - (calls.at(-1)?.at || fact.last) < WAIT[Math.min(calls.length, WAIT.length - 1)]) return null
  if (calls.length < NUDGES) return { do: 'wake', text: need }
  return told ? null : { do: 'tell', text: `議長が${NUDGES}回の声かけに応じません。チャットを見てください` }
}

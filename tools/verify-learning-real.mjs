/**
 * 离线只读真实记录核验（不写入、不联网、不进自动测试）。
 *
 * 读取本机真实 events.jsonl（仅取 cursor 119535 的 hearthstone.turn 与 119538 的 desktop-pet say）
 * 与 Power.log 中 2026-12-19 15:26:59.826 开始的那一局，验证：
 *   扩展建议(119535) → 真实播报(119538) → 随后实际动作 的端到端对照。
 * 输出只含结构化摘要（无聊天全文、无玩家名）。
 *
 * 用法：node tools/verify-learning-real.mjs [eventsPath] [powerLogPath]
 */
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { PowerLogParser, visibleStateFromSnapshot } from '../src/parser.ts';
import { correlateSuggestions } from '../src/learning.ts';

const EVENTS = process.argv[2]
  || 'E:/Coopanion/data/home/companion/data/runs/r-20261219-140828-e62d/events.jsonl';
const POWER = process.argv[3]
  || 'E:/Hearthstone/Logs/Hearthstone_2026_12_19_14_20_25/Power.log';

async function main() {
  if (!existsSync(EVENTS)) { console.error('events 文件不存在:', EVENTS); process.exit(2); }
  const wantedCursors = new Set([119535, 119538]);
  const events = [];
  for (const line of readFileSync(EVENTS, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!wantedCursors.has(ev.cursor)) continue;
    events.push(ev);
  }

  let actions = [];
  let turnStates = [];
  let parsed = false;
  if (existsSync(POWER)) {
    const p = new PowerLogParser(() => '2026-12-19T15:34:05+08:00');
    p.setLocalPlayerId(2);
    const rl = createInterface({ input: createReadStream(POWER, { encoding: 'latin1' }), crlfDelay: Infinity });
    let capturing = false;
    let lines = 0;
    for await (const raw of rl) {
      const line = Buffer.from(raw, 'latin1').toString('utf8');
      const m = /^[A-Z] (\d{2}:\d{2}:\d{2}\.\d+)/.exec(line);
      if (!m) continue;
      const ts = m[1];
      if (!capturing) {
        if (/GameState\.DebugPrintPower\(\) - CREATE_GAME\s*$/.test(line) && ts >= '15:26:59.826' && ts <= '15:26:59.827') {
          capturing = true;
        } else continue;
      } else if (/GameState\.DebugPrintPower\(\) - CREATE_GAME\s*$/.test(line) && ts > '15:27:00') {
        break;
      }
      p.feed([line]);
      lines += 1;
      if (lines > 400000) break;
    }
    rl.close();
    const snap = p.snapshot();
    parsed = Boolean(snap && snap.turn > 0);
    actions = p.allActions(2000).map((a) => ({
      seq: a.seq, turn: a.turn, who: a.who, kind: a.kind,
      ...(a.entityId !== undefined ? { entityId: a.entityId } : {}),
      ...(a.cardId ? { cardId: a.cardId } : {}),
      ...(a.cardName ? { cardName: a.cardName } : {}),
      ...(a.targetEntityId !== undefined ? { targetEntityId: a.targetEntityId } : {}),
      ...(a.targetKind ? { targetKind: a.targetKind } : {}),
      ...(a.targetName ? { targetName: a.targetName } : {}),
      ...(a.logTime ? { logTime: a.logTime } : {}),
      ...(a.observedAt ? { observedAt: a.observedAt } : {}),
      ...(a.stateBefore ? { stateBefore: a.stateBefore } : {}),
      ...(a.actionSource ? { source: a.actionSource } : {}),
    }));
    turnStates = p.turnTimeline().filter((t) => t.state).map((t) => ({ turn: t.turn, state: visibleStateFromSnapshot(t.state) }));
    console.log('Power.log 脱敏片段:', {
      parsed, turn: snap?.turn, result: snap?.result, endedBy: snap?.endedBy,
      myClass: snap?.me.heroClass, oppClass: snap?.opponent.heroClass,
      actions: actions.length,
    });
  } else {
    console.log('Power.log 不存在，仅展示 events 侧摘要:', POWER);
  }

  const turnEvent = events.find((e) => e.cursor === 119535);
  const sayEvent = events.find((e) => e.cursor === 119538);
  const delivered = turnEvent ? [{
    type: turnEvent.type, senderKey: turnEvent.senderKey, cursor: turnEvent.cursor, ts: turnEvent.ts,
    text: turnEvent.text, delivered: true, meta: turnEvent.meta,
  }] : [];
  const says = sayEvent ? [{
    type: sayEvent.type, source: sayEvent.source, cursor: sayEvent.cursor, ts: sayEvent.ts,
    text: sayEvent.text, meta: sayEvent.meta,
  }] : [];
  const correlated = correlateSuggestions({
    gameId: 'real-2026-12-19',
    actions,
    turnStates,
    deliveredEvents: delivered,
    says,
  });
  const spoken = correlated.suggestions.find((s) => s.source === 'speech');
  const myT16 = actions.filter((a) => a.turn === 16 && a.who === 'me');
  const lastMyT16Seq = myT16.length ? Math.max(...myT16.map((a) => a.seq)) : Infinity;
  const golemAfter = actions.find((a) =>
    a.who === 'opponent' && a.kind === 'attack' && a.cardName === '钢铁魔像' && a.seq > lastMyT16Seq);
  console.log('端到端对照摘要:', JSON.stringify({
    extensionPlan: correlated.suggestions.find((s) => s.source === 'extension')?.plan,
    spokenPlan: spoken?.plan,
    association: spoken?.association,
    comparison: spoken?.comparison,
    ruleErrors: correlated.ruleErrors.length,
    golemAttackAfterMyT16: golemAfter
      ? { seq: golemAfter.seq, turn: golemAfter.turn, cardName: golemAfter.cardName, targetName: golemAfter.targetName }
      : null,
  }, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });

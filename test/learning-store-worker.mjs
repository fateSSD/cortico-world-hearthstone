/** 多进程并发测试用子进程：不做类型检查，直接驱动 LearningStore 的真实文件锁/事务。 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LearningStore } from '../src/learning.ts';

const [, , mode, dir, ...rest] = process.argv;
const settings = () => ({ enabled: true, minGames: 5, minShare: 0.7, minStrategyGames: 10, keepGames: 200 });
const fact = (id) => ({
  gameId: id, schemaVersion: 1, startedAt: '', endedAt: '', mode: 'm', versionKey: 'v', deckFingerprint: 'd',
  myClass: '圣骑士', oppClass: '战士', localPlayerId: 2, profileKey: 'local-user', eligible: true, turns: 1,
  opening: null, actions: [],
});
const result = (id) => ({ gameId: id, result: 'won', endedBy: 'normal', turns: 1 });

if (mode === 'record') {
  const prefix = rest[0];
  const count = Number(rest[1] || 10);
  const store = new LearningStore(dir, { getSettings: settings, now: () => '2026-12-20T10:00:00+08:00' });
  let ok = 0;
  const errors = [];
  for (let i = 0; i < count; i += 1) {
    const id = `${prefix}-${i}`;
    try {
      if (store.recordGame(fact(id), result(id)) === 'recorded') ok += 1;
    } catch (e) {
      errors.push(String(e?.message ?? e));
    }
  }
  console.log(JSON.stringify({ ok, errors }));
} else if (mode === 'recordOne') {
  const id = rest[0];
  const store = new LearningStore(dir, { getSettings: settings, now: () => '2026-12-20T10:00:00+08:00' });
  let outcome = 'error';
  let error = '';
  try { outcome = store.recordGame(fact(id), result(id)); } catch (e) { error = String(e?.message ?? e); }
  console.log(JSON.stringify({ outcome, error }));
} else if (mode === 'clear') {
  const store = new LearningStore(dir, { getSettings: settings, now: () => '2026-12-20T10:00:00+08:00' });
  const ok = store.clear();
  console.log(JSON.stringify({ ok }));
} else if (mode === 'blocked') {
  const id = rest[0];
  const ready = join(dir, `ready-${id}.flag`);
  const release = join(dir, `release-${id}.flag`);
  let blocked = false;
  const store = new LearningStore(dir, {
    getSettings: settings,
    now: () => {
      if (!blocked) {
        blocked = true;
        writeFileSync(ready, 'ready', 'utf8');
        const deadline = Date.now() + 8000;
        while (!existsSync(release) && Date.now() < deadline) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
      return '2026-12-20T10:00:00+08:00';
    },
  });
  let outcome = 'error';
  try { outcome = store.recordGame(fact(id), result(id)); } catch (e) { outcome = `error:${String(e?.message ?? e)}`; }
  console.log(JSON.stringify({ outcome }));
}

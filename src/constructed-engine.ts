/**
 * 传统对战子引擎封装（ConstructedEngine）。
 *
 * 复用经过充分验证的 `PowerLogParser`，并将其隔离在 ModeRouter 之下，
 * 确保与酒馆战棋子引擎互不干扰、传统对战体验零回归。
 */
import { PowerLogParser, type FeedDelta, type GameSnapshot } from './parser.ts';

export class ConstructedEngine {
  readonly parser: PowerLogParser;

  constructor(nowIso: () => string = () => new Date().toISOString()) {
    this.parser = new PowerLogParser(nowIso);
  }

  setHistoryLimit(limit: number): void {
    this.parser.setHistoryLimit(limit);
  }

  setLocalPlayerId(id: 1 | 2 | null): void {
    this.parser.setLocalPlayerId(id);
  }

  reset(): void {
    this.parser.reset();
  }

  feed(lines: readonly string[]): FeedDelta {
    return this.parser.feed(lines);
  }

  snapshot(): GameSnapshot | null {
    return this.parser.snapshot();
  }

  drainMyTurns() {
    return this.parser.drainMyTurns();
  }

  getMatchFingerprint(): string | null {
    const snap = this.parser.snapshot();
    if (!snap || !snap.me.heroCardId) return null;
    return `constructed:${snap.me.heroCardId}:${snap.me.name || snap.me.heroClass}`;
  }
}

const BOT_PROFILES = {
  elo800: { depth: 4, movetimeMs: 700, mistakeChance: 0.45, candidateCount: 6 },
  elo1200: { depth: 8, movetimeMs: 1200, mistakeChance: 0.25, candidateCount: 5 },
  elo1600: { depth: 14, movetimeMs: 1800, mistakeChance: 0, candidateCount: 0 },
  elo2000: { depth: 16, movetimeMs: 2500, mistakeChance: 0, candidateCount: 0 },
  elo2200: { depth: 18, movetimeMs: 3500, mistakeChance: 0, candidateCount: 0 },
  boss: { depth: 20, movetimeMs: 4500, mistakeChance: 0, candidateCount: 0 },
};
const TAG_SYMBOLS = { brilliant: '!!', great: '!', best: '★', inaccuracy: '?!', mistake: '?', blunder: '??' };
const TIERS = [
  [0.06, 70, 'okay'],
  [0.12, 150, 'inaccuracy'],
  [0.22, 300, 'mistake'],
];
const REVIEW_SEARCH_OPTIONS = { depth: 12, nodes: 500_000 };
const BRILLIANT_MAX_CP_LOSS = 50;
const BRILLIANT_MIN_CRITICAL_LOSS = 0.1;
const BRILLIANT_ALREADY_WINNING_CP = 700;

const sideSign = (cp, turn) => (turn === 'w' ? cp : -cp);

function toCentipawns({ scoreType, scoreValue }) {
  return scoreType !== 'mate' ? scoreValue : Math.sign(scoreValue) * Math.max(0, 30000 - Math.abs(scoreValue) * 100);
}

function expectedPoints({ scoreType, scoreValue }, perspective = 1) {
  const score = scoreValue * perspective;
  if (scoreType === 'mate') return score === 0 ? 0.5 : Number(score > 0);
  return 1 / (1 + Math.exp(-0.0035 * score));
}

const moveAccuracy = (loss) => Math.max(0, Math.min(100, 103.16 * Math.exp(-4 * loss) - 3.17));
const averageAccuracy = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 100);
const isGameChangingMove = (beforeWhiteCp, turn, afterEp) => {
  if (!Number.isFinite(beforeWhiteCp)) return false;
  const beforeEp = expectedPoints({ scoreType: 'cp', scoreValue: beforeWhiteCp }, turn === 'w' ? 1 : -1);
  const savesLosingPosition = beforeEp < 0.4 && afterEp >= 0.45;
  const turnsEqualPosition = beforeEp >= 0.4 && beforeEp <= 0.6 && afterEp >= 0.7;
  return savesLosingPosition || turnsEqualPosition;
};
const classifyMove = (loss, cpLoss, isTopMove, brilliant, great) => {
  if (brilliant) return 'brilliant';
  if (great) return 'great';
  if (isTopMove && cpLoss <= 10) return 'best';
  return TIERS.find(([maxLoss, maxCpLoss]) => loss < maxLoss && cpLoss <= maxCpLoss)?.[2] ?? 'blunder';
};

export class GuitarfishClient {
  constructor(workerUrl, hashMb = 32, model = 'mini') {
    Object.assign(this, { workerUrl, hashMb, model, nextId: 1, pending: new Map(), worker: null });
    this.readyPromise = this._spawn();
  }

  _failAll(error) {
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  _spawn() {
    const worker = (this.worker = new Worker(new URL(this.workerUrl, import.meta.url), { type: 'module' }));
    worker.onmessage = ({ data: { id, type, payload, error } = {} }) => {
      const p = this.pending.get(id);
      if (!p) return;
      if (type === 'info') {
        try { p.onInfo?.(payload); } catch (e) { this.pending.delete(id); p.reject(e); }
        return;
      }
      this.pending.delete(id);
      if (type === 'error') p.reject(new Error(error || 'WASM worker request failed'));
      else p.resolve(payload);
    };
    worker.onerror = (e) => this._failAll(new Error(e?.message || 'Worker load failed'));
    return this._call('init', { hashMb: this.hashMb, model: this.model });
  }

  _call(type, payload = {}, onInfo) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onInfo });
      this.worker.postMessage({ id, type, payload });
    });
  }

  async _ready(type, payload, onInfo) {
    await this.readyPromise;
    return this._call(type, payload, onInfo);
  }

  analyze(fen, historyMoves = [], options = {}, onInfo) {
    return this._ready('search', { fen, historyMoves, options }, onInfo);
  }

  async playBot(fen, historyMoves = [], preset = 'elo1600') {
    const profile = BOT_PROFILES[preset] ?? BOT_PROFILES.elo1600;
    const result = await this.analyze(fen, historyMoves, {
      depth: profile.depth,
      movetimeMs: profile.movetimeMs,
    });
    const evaluation = { ...result };
    if (
      profile.mistakeChance > 0
      && !(result.scoreType === 'mate' && result.scoreValue > 0)
      && Math.random() < profile.mistakeChance
    ) {
      const alternatives = (await this.legalMoves(fen)).filter((move) => move !== result.bestMove);
      const candidates = [];
      while (candidates.length < profile.candidateCount && alternatives.length) {
        const index = Math.floor(Math.random() * alternatives.length);
        candidates.push(alternatives.splice(index, 1)[0]);
      }
      if (candidates.length) {
        const weaker = await this.analyze(fen, historyMoves, { depth: 1, rootMoves: candidates });
        if (weaker.bestMove) result.bestMove = weaker.bestMove;
      }
    }
    return { ...result, eval: evaluation };
  }

  legalMoves(fen) { return this._ready('legalMoves', { fen }); }
  evalSacrifice(fen, moveUci) { return this._ready('evalSacrifice', { fen, moveUci }); }
  clearHash() { return this._ready('clearHash'); }

  async reviewGame(positions, onProgress) {
    await this.readyPromise;
    const id = `review-${Date.now()}-${this.nextId}`;
    const search = (fen, hist = [], options = REVIEW_SEARCH_OPTIONS) => this.analyze(fen, hist, options);
    const items = [];
    const acc = { w: [], b: [] };
    let next = null; // Reuse the post-move search as the next position's best-line search.

    for (let index = 0; index < positions.length; index++) {
      const p = positions[index];
      const best = next ?? await search(p.fen, p.historyMoves);
      next = null;
      const bestCp = toCentipawns(best);
      const bestEp = expectedPoints(best);
      let played = { cp: bestCp, type: best.scoreType, value: best.scoreValue, ep: bestEp };
      const brilliantCandidate = p.playedMove === best.bestMove
        && !p.checkmateAfter
        && !p.drawAfter
        && !p.forced
        && !p.inCheck
        && !p.isPromotion
        && !p.freeCapture
        && !(best.scoreType === 'mate' && best.scoreValue > 0)
        && bestCp < BRILLIANT_ALREADY_WINNING_CP
        && bestCp >= 0;
      const pieceSacrifice = brilliantCandidate
        && (await this.evalSacrifice(p.fen, p.playedMove)).isPieceSacrifice;

      if (p.checkmateAfter) {
        played = { cp: 30000, type: 'mate', value: 0, ep: 1 };
      } else if (p.drawAfter) {
        played = { cp: 0, type: 'cp', value: 0, ep: 0.5 };
      } else if (p.playedMove !== best.bestMove || pieceSacrifice) {
        next = await search(p.afterFen, p.afterHistoryMoves);
        played = { cp: -toCentipawns(next), type: next.scoreType, value: -next.scoreValue, ep: expectedPoints(next, -1) };
      }

      const loss = Math.max(0, bestEp - played.ep);
      const cpLoss = Math.max(0, bestCp - played.cp);
      let criticalLoss = 0;
      if (pieceSacrifice && played.cp >= 0 && !(played.type === 'mate' && played.value > 0)) {
        const alternatives = (await this.legalMoves(p.fen)).filter((move) => move !== best.bestMove);
        if (alternatives.length) {
          const second = await search(p.fen, p.historyMoves, {
            ...REVIEW_SEARCH_OPTIONS,
            rootMoves: alternatives,
          });
          const secondIsWinning = second.scoreType === 'mate'
            ? second.scoreValue > 0
            : second.scoreValue >= BRILLIANT_ALREADY_WINNING_CP;
          if (!secondIsWinning) criticalLoss = Math.max(0, bestEp - expectedPoints(second));
        }
      }
      const brilliant = pieceSacrifice
        && loss < 0.01
        && cpLoss <= BRILLIANT_MAX_CP_LOSS
        && criticalLoss >= BRILLIANT_MIN_CRITICAL_LOSS;
      const great = !brilliant
        && loss < 0.01
        && cpLoss <= 20
        && isGameChangingMove(items[index - 1]?.beforeWhiteCp, p.turn, played.ep);
      const tag = classifyMove(loss, cpLoss, p.playedMove === best.bestMove, brilliant, great);
      acc[p.turn].push(moveAccuracy(loss));

      const item = {
        index, tag, symbol: TAG_SYMBOLS[tag],
        bestMove: best.bestMove, playedMove: p.playedMove,
        scoreType: played.type, scoreValue: played.value,
        beforeScoreType: best.scoreType,
        beforeScoreValue: best.scoreValue,
        beforeWhiteCp: sideSign(toCentipawns(best), p.turn),
        whiteCp: sideSign(played.cp, p.turn),
      };
      items.push(item);
      onProgress?.({ id, item, done: index + 1, total: positions.length });
    }

    return {
      cancelled: false,
      items,
      summary: { whiteAccuracy: averageAccuracy(acc.w), blackAccuracy: averageAccuracy(acc.b) },
    };
  }

  hardReset(model = this.model) {
    this._failAll(new Error('WASM worker was reset'));
    this.worker?.terminate();
    this.model = model;
    return (this.readyPromise = this._spawn());
  }
}
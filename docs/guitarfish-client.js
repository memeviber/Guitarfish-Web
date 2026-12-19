const BOT_PROFILES = {
  elo800: {
    depth: 2, nodes: 400, movetimeMs: 500,
    mistakeChance: 0.8, rankedCount: 2, randomCount: 4,
    altDepth: 2, altNodes: 250, blunderDepth: 1, blunderNodes: 150,
    temperature: 220, maxCpLoss: 600,
  },
  elo1200: {
    depth: 3, nodes: 1400, movetimeMs: 800,
    mistakeChance: 0.7, rankedCount: 3, randomCount: 5,
    altDepth: 3, altNodes: 700, blunderDepth: 2, blunderNodes: 350,
    temperature: 120, maxCpLoss: 320,
  },
  elo1600: {
    depth: 5, nodes: 6000, movetimeMs: 1200,
    mistakeChance: 0.6, rankedCount: 3, randomCount: 6,
    altDepth: 4, altNodes: 2500, blunderDepth: 3, blunderNodes: 900,
    temperature: 65, maxCpLoss: 160,
  },
  elo2000: {
    depth: 7, nodes: 22000, movetimeMs: 1800,
    mistakeChance: 0.5, rankedCount: 3, randomCount: 0,
    altDepth: 5, altNodes: 6000, blunderDepth: 0, blunderNodes: 0,
    temperature: 32, maxCpLoss: 75,
  },
  elo2200: {
    depth: 9, nodes: 60000, movetimeMs: 2500,
    mistakeChance: 0.35, rankedCount: 2, randomCount: 0,
    altDepth: 6, altNodes: 12000, blunderDepth: 0, blunderNodes: 0,
    temperature: 20, maxCpLoss: 45,
  },
  boss: { depth: 20, movetimeMs: 4500, mistakeChance: 0 },
};
const TAG_SYMBOLS = { brilliant: '!!', great: '!', best: '★', inaccuracy: '?!', mistake: '?', blunder: '??' };
const TIERS = [
  [0.06, 70, 'okay'],
  [0.12, 150, 'inaccuracy'],
  [0.22, 300, 'mistake'],
];
const REVIEW_SEARCH_OPTIONS = { depth: 20, nodes: 1_000_000, movetimeMs: 1200 };
const BRILLIANT_MAX_CP_LOSS = 50;
const BRILLIANT_MIN_CP = -50;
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
    const searchOptions = { depth: profile.depth, movetimeMs: profile.movetimeMs };
    if (profile.nodes) searchOptions.nodes = profile.nodes;
    const result = await this.analyze(fen, historyMoves, searchOptions);
    const evaluation = { ...result };

    if (
      profile.mistakeChance > 0
      && result.bestMove
      && Number.isFinite(result.scoreValue)
      && !(result.scoreType === 'mate' && result.scoreValue > 0)
      && Math.random() < profile.mistakeChance
    ) {
      const bestCp = toCentipawns(result);
      const pool = [{ move: result.bestMove, cp: bestCp }];
      const seen = new Set([result.bestMove]);
      let remaining = (await this.legalMoves(fen)).filter((move) => !seen.has(move));

      for (let i = 0; i < profile.rankedCount && remaining.length; i++) {
        const alt = await this.analyze(fen, historyMoves, {
          depth: profile.altDepth,
          nodes: profile.altNodes,
          rootMoves: remaining,
        });
        if (!alt?.bestMove || seen.has(alt.bestMove) || !Number.isFinite(alt.scoreValue)) break;
        seen.add(alt.bestMove);
        pool.push({ move: alt.bestMove, cp: toCentipawns(alt) });
        remaining = remaining.filter((move) => move !== alt.bestMove);
      }

      if (profile.randomCount > 0 && remaining.length) {
        const sample = [];
        const rest = remaining.slice();
        while (sample.length < profile.randomCount && rest.length) {
          const index = Math.floor(Math.random() * rest.length);
          sample.push(rest.splice(index, 1)[0]);
        }
        const weaker = await this.analyze(fen, historyMoves, {
          depth: profile.blunderDepth,
          nodes: profile.blunderNodes,
          rootMoves: sample,
        });
        if (weaker?.bestMove && !seen.has(weaker.bestMove) && Number.isFinite(weaker.scoreValue)) {
          pool.push({ move: weaker.bestMove, cp: toCentipawns(weaker) });
        }
      }

      const eligible = pool.filter(({ cp }) => Math.max(0, bestCp - cp) <= profile.maxCpLoss);
      const candidates = eligible.length ? eligible : [pool[0]];
      const weights = candidates.map(({ cp }) => Math.exp(-Math.max(0, bestCp - cp) / profile.temperature));
      let roll = Math.random() * weights.reduce((sum, w) => sum + w, 0);
      for (let i = 0; i < candidates.length; i++) {
        roll -= weights[i];
        if (roll <= 0 || i === candidates.length - 1) {
          result.bestMove = candidates[i].move;
          break;
        }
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

      if (p.checkmateAfter) {
        played = { cp: 30000, type: 'mate', value: 0, ep: 1 };
      } else if (p.drawAfter) {
        played = { cp: 0, type: 'cp', value: 0, ep: 0.5 };
      } else if (p.playedMove !== best.bestMove) {
        next = await search(p.afterFen, p.afterHistoryMoves);
        played = { cp: -toCentipawns(next), type: next.scoreType, value: -next.scoreValue, ep: expectedPoints(next, -1) };
      }

      const rawLoss = Math.max(0, bestEp - played.ep);
      const rawCpLoss = Math.max(0, bestCp - played.cp);
      const isTopMove = p.playedMove === best.bestMove;
      const loss = isTopMove ? 0 : rawLoss;
      const cpLoss = isTopMove ? 0 : rawCpLoss;

      const brilliantCandidate = !p.checkmateAfter
        && !p.drawAfter
        && !p.forced
        && !p.inCheck
        && !p.isPromotion
        && !p.freeCapture
        && !(best.scoreType === 'mate' && best.scoreValue > 0)
        && bestCp < BRILLIANT_ALREADY_WINNING_CP
        && bestCp >= BRILLIANT_MIN_CP
        && (isTopMove || (rawLoss < 0.03 && rawCpLoss <= BRILLIANT_MAX_CP_LOSS));
      const pieceSacrifice = brilliantCandidate
        && (await this.evalSacrifice(p.fen, p.playedMove)).isPieceSacrifice;

      if (pieceSacrifice && isTopMove && !p.checkmateAfter && !p.drawAfter) {
        next = await search(p.afterFen, p.afterHistoryMoves);
        played = { cp: -toCentipawns(next), type: next.scoreType, value: -next.scoreValue, ep: expectedPoints(next, -1) };
      }

      const verifyLoss = Math.max(0, bestEp - played.ep);
      const verifyCpLoss = Math.max(0, bestCp - played.cp);
      const verifyWinningMate = played.type === 'mate' && played.value > 0;
      let criticalLoss = 0;
      if (
        pieceSacrifice
        && verifyLoss < 0.03
        && verifyCpLoss <= BRILLIANT_MAX_CP_LOSS
        && (verifyWinningMate || played.cp >= BRILLIANT_MIN_CP)
      ) {
        const alternatives = (await this.legalMoves(p.fen)).filter((move) => move !== p.playedMove);
        if (alternatives.length) {
          const second = await search(p.fen, p.historyMoves, {
            ...REVIEW_SEARCH_OPTIONS,
            rootMoves: alternatives,
          });
          const secondIsWinning = second.scoreType === 'mate'
            ? second.scoreValue > 0
            : second.scoreValue >= BRILLIANT_ALREADY_WINNING_CP;
          if (!secondIsWinning) {
            const refEp = isTopMove ? bestEp : played.ep;
            criticalLoss = Math.max(0, refEp - expectedPoints(second));
          }
        }
      }
      const brilliant = pieceSacrifice
        && verifyLoss < 0.03
        && verifyCpLoss <= BRILLIANT_MAX_CP_LOSS
        && (verifyWinningMate || played.cp >= BRILLIANT_MIN_CP)
        && criticalLoss >= BRILLIANT_MIN_CRITICAL_LOSS;
      const great = !brilliant
        && loss < 0.01
        && cpLoss <= 20
        && isGameChangingMove(items[index - 1]?.beforeWhiteCp, p.turn, played.ep);
      const tag = classifyMove(loss, cpLoss, isTopMove, brilliant, great);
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

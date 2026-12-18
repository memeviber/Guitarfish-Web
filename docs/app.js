let Chess;
try {
  ({ Chess } = await import('https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm'));
} catch {
  try {
    ({ Chess } = await import('https://esm.sh/chess.js@1.4.0'));
  } catch (error) {
    const status = document.getElementById('statusPill');
    if (status) {
      status.textContent = 'Failed to load chess.js (check your network or CDN)';
      status.className = 'status-pill error';
    }
    const board = document.getElementById('board');
    if (board) {
      board.textContent = 'Could not load the chessboard library. Check your network or CDN, then reload the page.';
    }
    throw error;
  }
}
import { GuitarfishClient } from './guitarfish-client.js';

// Load the standard Cburnett Staunton SVG set from Lichess's static assets.
const PIECE_CODES = ['wp', 'wn', 'wb', 'wr', 'wq', 'wk', 'bp', 'bn', 'bb', 'br', 'bq', 'bk'];
const PIECE_RASTER_SIZE = 256;
const pieceUrlCache = new Map();
const rawPieceUrl = (pieceCode) =>
  `https://lichess1.org/assets/piece/cburnett/${pieceCode[0]}${pieceCode[1].toUpperCase()}.svg`;
const PIECE_IMAGE_URL = (pieceCode) => pieceUrlCache.get(pieceCode) || rawPieceUrl(pieceCode);

async function createHighResolutionPieceUrl(pieceCode) {
  const response = await fetch(rawPieceUrl(pieceCode));
  if (!response.ok) throw new Error(`Could not load ${pieceCode}: HTTP ${response.status}`);

  const sourceUrl = URL.createObjectURL(await response.blob());
  try {
    const source = new Image();
    source.src = sourceUrl;
    await source.decode();

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = PIECE_RASTER_SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create a canvas context for chess pieces');
    context.drawImage(source, 0, 0, PIECE_RASTER_SIZE, PIECE_RASTER_SIZE);

    const png = await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`Could not rasterize ${pieceCode}`));
      }, 'image/png');
    });
    return URL.createObjectURL(png);
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

async function preloadCrispPieces() {
  await Promise.all(PIECE_CODES.map(async (code) => {
    try {
      pieceUrlCache.set(code, await createHighResolutionPieceUrl(code));
    } catch (error) {
      console.error(`Could not prepare high-resolution ${code} piece; using its SVG source.`, error);
    }
  }));

  for (const image of document.querySelectorAll('.piece-svg img, .promo-choice img')) {
    const code = image.dataset.piece;
    if (code && pieceUrlCache.has(code)) image.src = PIECE_IMAGE_URL(code);
  }
}

function createPieceImage(pieceCode) {
  const image = document.createElement('img');
  image.src = PIECE_IMAGE_URL(pieceCode);
  image.dataset.piece = pieceCode;
  image.alt = `${pieceCode[0] === 'w' ? 'White' : 'Black'} ${pieceCode[1]}`;
  image.draggable = false;
  return image;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const TAG_COLORS = {
  brilliant: '#1baca6',
  great: '#5c8bb0',
  best: '#96bc4b',
  okay: '#a8a39a',
  inaccuracy: '#f7c045',
  mistake: '#e6912c',
  blunder: '#ca3431',
};

const el = (id) => document.getElementById(id);

const state = {
  mode: 'play', // 'play' | 'review'
  initialFen: START_FEN,
  game: new Chess(),
  history: [], // verbose move objects from initialFen
  branches: [],
  viewPly: 0, // 0..history.length
  flipped: false,
  humanSide: 'w',
  selectedSq: null,
  legalDests: [],
  wasmReady: false,
  botThinking: false,
  soundOn: true,
  clocks: { enabled: false, wMs: 300000, bMs: 300000, incMs: 0, timer: null, lastTick: 0 },
  liveArrow: null, // { from, to }
  boardMarks: { squares: [], arrows: [] },
  reviewResults: [], // indexed by ply (0..history.length-1)
  audioCtx: null,
  activeReviewId: null,
  liveAnalysisGeneration: 0,
  liveAnalysisTask: null,
  queuedLiveAnalysis: null,
  liveAnalysisResetPromise: null,
  playStarted: false,
  gameEnded: false,
  gameGeneration: 0,
  playEvalGeneration: 0,
};

const boardSquares = new Map();
let boardOrientation = null;
const client = new GuitarfishClient('./guitarfish-worker.bundle.js', 32);

client.readyPromise
  .then(() => {
    state.wasmReady = true;
    setStatus('WASM ready', 'ready');
    if (state.mode === 'review' && el('liveAnalysisToggle').checked) runLiveAnalysis();
    if (state.mode === 'play' && state.game.turn() !== state.humanSide && !state.game.isGameOver()) {
      triggerBotMove();
    }
  })
  .catch((error) => {
    state.wasmReady = false;
    setStatus('Demo mode (WASM not built)', 'demo');
    console.error('Failed to initialize the WASM engine:', error);
    if (state.mode === 'review' && el('liveAnalysisToggle').checked) {
      el('engineStats').textContent = 'Engine unavailable';
      el('livePvLine').textContent = 'The WASM engine could not be initialized.';
    }
  });

function setStatus(text, kind = '') {
  const pill = el('statusPill');
  pill.textContent = text;
  pill.className = `status-pill ${kind}`;
}

function showToast(msg) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), 2400);
}

function playSound(kind) {
  if (!state.soundOn) return;
  try {
    if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const ctx = state.audioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    if (kind === 'capture') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(90, now + 0.08);
      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.start(now);
      osc.stop(now + 0.09);
    } else if (kind === 'check') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(340, now + 0.14);
      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.start(now);
      osc.stop(now + 0.15);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(175, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.06);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.start(now);
      osc.stop(now + 0.07);
    }
  } catch { /* Ignore audio initialization failures until user interaction. */ }
}

function getBoardAtPly(ply) {
  return new Chess(ply === 0 ? state.initialFen : state.history[ply - 1].after);
}

function moveKey(move) {
  return `${move.from}${move.to}${move.promotion || ''}`;
}

function branchKey(moves) {
  return moves.map(moveKey).join(',');
}

function saveCurrentBranchContinuation(parentPly) {
  const continuation = state.history.slice(parentPly);
  if (continuation.length === 0) return;
  const key = branchKey(continuation);
  let parent = state.branches.find((branch) => branch.parentPly === parentPly);
  if (!parent) {
    parent = { parentPly, variants: [] };
    state.branches.push(parent);
  }
  if (!parent.variants.some((variant) => branchKey(variant.moves) === key)) {
    parent.variants.push({ moves: continuation.map((move) => ({ ...move })) });
  }
}

function rebuildActiveGame() {
  state.game = new Chess(state.initialFen);
  for (const move of state.history) {
    state.game.move({ from: move.from, to: move.to, promotion: move.promotion });
  }
  state.viewPly = state.history.length;
}

function switchBranch(parentPly, variantIndex) {
  const parent = state.branches.find((branch) => branch.parentPly === parentPly);
  if (!parent?.variants[variantIndex]) return;

  saveCurrentBranchContinuation(parentPly);
  const variant = parent.variants[variantIndex];
  state.history = variant.moves.map((move) => ({ ...move }));
  rebuildActiveGame();
  state.reviewResults = [];
  state.selectedSq = null;
  state.legalDests = [];
  state.liveArrow = null;
  clearBoardMarks();
  el('branchPanel').classList.add('hidden');
  renderBoard();
  if (state.mode === 'review' && el('liveAnalysisToggle').checked) runLiveAnalysis();
  showToast('Branch opened');
}

function renderBranchPanel() {
  const panel = el('branchPanel');
  const button = el('branchesBtn');
  const hasBranches = state.branches.length > 0;
  button.classList.toggle('hidden', !hasBranches);
  button.textContent = `Branches (${state.branches.length})`;
  if (!hasBranches) {
    panel.classList.add('hidden');
    panel.replaceChildren();
    return;
  }

  const rows = [];
  for (const parent of [...state.branches].sort((a, b) => b.parentPly - a.parentPly)) {
    const row = document.createElement('div');
    row.className = 'branch-row';
    const title = document.createElement('span');
    title.className = 'branch-title';
    title.textContent = parent.parentPly === 0 ? 'Start position' : `After move ${parent.parentPly}`;
    row.appendChild(title);

    parent.variants.forEach((variant, index) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'branch-item';
      const san = variant.moves.map((move) => move.san).join(' ');
      item.textContent = san || `Branch ${index + 1}`;
      item.onclick = () => switchBranch(parent.parentPly, index);
      row.appendChild(item);
    });
    rows.push(row);
  }
  panel.replaceChildren(...rows);
}

function getHistoryUciUpTo(ply) {
  if (state.initialFen !== START_FEN) return [];
  return state.history.slice(0, ply).map((m) => m.from + m.to + (m.promotion || ''));
}

function refreshPlayEvaluation() {
  if (!state.wasmReady) {
    updateEvalBar(0);
    return;
  }

  const requestId = ++state.playEvalGeneration;
  const gameGeneration = state.gameGeneration;
  const fen = state.game.fen();
  const turn = state.game.turn();
  const historyMoves = getHistoryUciUpTo(state.history.length);
  const applyResult = (result) => {
    if (
      requestId !== state.playEvalGeneration
      || gameGeneration !== state.gameGeneration
      || state.mode !== 'play'
      || state.game.fen() !== fen
      || result?.scoreValue === undefined
    ) return;

    const whiteCp = turn === 'w' ? result.scoreValue : -result.scoreValue;
    updateEvalBar(whiteCp, result.scoreType, result.scoreValue);
  };

  client.analyze(fen, historyMoves, { depth: 6 }, applyResult).then(applyResult).catch((error) => {
    if (requestId !== state.playEvalGeneration) return;
    console.error('Failed to refresh the evaluation after undo:', error);
    showToast('Could not update the evaluation.');
  });
}

function sqCenterSvg(sq) {
  const f = FILES.indexOf(sq[0]);
  const r = parseInt(sq[1], 10) - 1;
  const x = state.flipped ? (7 - f) * 100 + 50 : f * 100 + 50;
  const y = state.flipped ? r * 100 + 50 : (7 - r) * 100 + 50;
  return { x, y };
}

function toggleBoardMark(square) {
  const index = state.boardMarks.squares.indexOf(square);
  if (index >= 0) state.boardMarks.squares.splice(index, 1);
  else state.boardMarks.squares.push(square);
  renderOverlay();
}

function toggleBoardArrow(from, to) {
  const index = state.boardMarks.arrows.findIndex((arrow) => arrow.from === from && arrow.to === to);
  if (index >= 0) state.boardMarks.arrows.splice(index, 1);
  else state.boardMarks.arrows.push({ from, to });
  renderOverlay();
}

function clearBoardMarks() {
  state.boardMarks.squares = [];
  state.boardMarks.arrows = [];
}

function renderOverlay() {
  const svg = el('boardOverlay');
  let html = `
    <defs>
      <marker id="arrowHead" markerWidth="4" markerHeight="4" refX="2.5" refY="2" orient="auto">
        <path d="M0,0 L4,2 L0,4 Z" fill="rgba(129, 182, 76, 0.88)" />
      </marker>
      <marker id="markArrowHead" markerWidth="4" markerHeight="4" refX="2.5" refY="2" orient="auto">
        <path d="M0,0 L4,2 L0,4 Z" fill="#df4b55" />
      </marker>
    </defs>
  `;

  // Best-move arrow from live analysis or game review.
  let arrow = state.liveArrow;
  if (!arrow && state.viewPly > 0) {
    const rev = state.reviewResults[state.viewPly - 1];
    if (rev && rev.bestMove && rev.bestMove !== rev.playedMove) {
      arrow = { from: rev.bestMove.slice(0, 2), to: rev.bestMove.slice(2, 4) };
    }
  }

  if (arrow && arrow.from && arrow.to) {
    const a = sqCenterSvg(arrow.from);
    const b = sqCenterSvg(arrow.to);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const bx = b.x - (dx / len) * 22;
    const by = b.y - (dy / len) * 22;
    html += `<line x1="${a.x}" y1="${a.y}" x2="${bx}" y2="${by}" stroke="rgba(129, 182, 76, 0.85)" stroke-width="16" stroke-linecap="round" marker-end="url(#arrowHead)" />`;
  }

  for (const square of state.boardMarks.squares) {
    const center = sqCenterSvg(square);
    html += `<rect x="${center.x - 50}" y="${center.y - 50}" width="100" height="100" fill="rgba(223, 75, 85, 0.45)" />`;
  }
  for (const mark of state.boardMarks.arrows) {
    const a = sqCenterSvg(mark.from);
    const b = sqCenterSvg(mark.to);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const bx = b.x - (dx / len) * 22;
    const by = b.y - (dy / len) * 22;
    html += `<line x1="${a.x}" y1="${a.y}" x2="${bx}" y2="${by}" stroke="rgba(223, 75, 85, 0.88)" stroke-width="16" stroke-linecap="round" marker-end="url(#markArrowHead)" />`;
  }

  // Move-classification badge in the top-right corner of the last-move square.
  if (state.viewPly > 0) {
    const rev = state.reviewResults[state.viewPly - 1];
    const mv = state.history[state.viewPly - 1];
    if (rev && rev.symbol && mv) {
      const c = sqCenterSvg(mv.to);
      const bx = c.x + 31;
      const by = c.y - 31;
      const color = TAG_COLORS[rev.tag] || '#96bc4b';
      html += `
        <circle cx="${bx}" cy="${by}" r="16" fill="${color}" stroke="#161512" stroke-width="2.5" />
        <text x="${bx}" y="${by + 5}" text-anchor="middle" font-size="14" font-weight="800" fill="#fff">${rev.symbol}</text>
      `;
    }
  }
  svg.innerHTML = html;
}

function updateEvalBar(whiteCp, scoreType = 'cp', scoreValue = 0) {
  let winWhite = 50;
  let label = '0.0';

  if (scoreType === 'mate') {
    winWhite = whiteCp > 0 ? 100 : 0;
    label = scoreValue === 0 ? 'M#' : `M${Math.abs(scoreValue)}`;
  } else {
    const boundedCp = Math.max(-900, Math.min(900, whiteCp));
    const chances = 2 / (1 + Math.exp(-0.00368208 * boundedCp)) - 1;
    winWhite = 50 + 50 * chances;
    const pawns = (whiteCp / 100).toFixed(1);
    label = whiteCp > 0 ? `+${pawns}` : pawns;
  }

  el('evalFill').style.height = `${winWhite}%`;
  el('evalScoreText').textContent = label;
  el('evalScoreText').setAttribute('aria-label', `Evaluation ${label}`);
  el('evalBar').title = `Position evaluation: ${label}`;
  el('evalBar').setAttribute('aria-label', `Position evaluation: ${label}`);
}

function ensureBoardSquares(boardEl) {
  const orientation = state.flipped ? 'flipped' : 'normal';
  if (boardOrientation === orientation && boardSquares.size === 64) return;

  boardSquares.clear();
  boardEl.replaceChildren();

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const rankIdx = state.flipped ? row : 7 - row;
      const fileIdx = state.flipped ? 7 - col : col;
      const sqName = FILES[fileIdx] + (rankIdx + 1);
      const isLight = (rankIdx + fileIdx) % 2 !== 0;
      const square = document.createElement('div');
      square.className = `sq ${isLight ? 'light' : 'dark'}`;
      square.dataset.sq = sqName;

      if (col === 0) {
        const rankLabel = document.createElement('span');
        rankLabel.className = 'coord-rank';
        rankLabel.textContent = rankIdx + 1;
        square.appendChild(rankLabel);
      }
      if (row === 7) {
        const fileLabel = document.createElement('span');
        fileLabel.className = 'coord-file';
        fileLabel.textContent = FILES[fileIdx];
        square.appendChild(fileLabel);
      }

      const pieceWrap = document.createElement('div');
      pieceWrap.className = 'piece-svg hidden';
      const pieceImage = document.createElement('img');
      pieceImage.draggable = false;
      pieceWrap.appendChild(pieceImage);
      square.appendChild(pieceWrap);

      const legalHint = document.createElement('div');
      legalHint.className = 'legal-hint hidden';
      square.appendChild(legalHint);

      boardEl.appendChild(square);
      boardSquares.set(sqName, { square, pieceWrap, pieceImage, legalHint });
    }
  }

  boardOrientation = orientation;
}

function renderBoard() {
  el('evalBar').classList.toggle('flipped', state.flipped);
  const view = getBoardAtPly(state.viewPly);
  const last = state.history[state.viewPly - 1];
  const checkedColor = view.inCheck() ? view.turn() : null;
  ensureBoardSquares(el('board'));

  for (const [sq, { square, pieceWrap, pieceImage, legalHint }] of boardSquares) {
    const piece = view.get(sq);
    square.classList.toggle('last-move', Boolean(last && (last.from === sq || last.to === sq)));
    square.classList.toggle('selected', state.selectedSq === sq);
    square.classList.toggle('in-check', Boolean(piece && piece.type === 'k' && piece.color === checkedColor));
    pieceWrap.classList.remove('dim');
    pieceWrap.classList.toggle('hidden', !piece);
    if (piece) {
      const code = piece.color + piece.type;
      if (pieceImage.dataset.piece !== code) {
        pieceImage.src = PIECE_IMAGE_URL(code);
        pieceImage.alt = `${piece.color === 'w' ? 'White' : 'Black'} ${piece.type}`;
        pieceImage.dataset.piece = code;
      }
    }
    legalHint.className = !state.legalDests.includes(sq) ? 'legal-hint hidden' : piece ? 'legal-ring' : 'legal-dot';
  }

  renderOverlay();
  renderMoveList();
  renderBranchPanel();
  updatePlayerBars();
  updateGameActions();
}

function renderMoveList() {
  const box = el('moveList');
  const scrollTop = box.scrollTop;
  const offset = state.initialFen.split(' ')[1] === 'b' ? 1 : 0;
  const total = state.history.length + offset;
  const rows = [];

  const cellAt = (i, moveNumber, color) => {
    const move = state.history[i];
    const cell = document.createElement('button');
    const ply = i + 1;
    cell.type = 'button';
    cell.className = `move-cell${state.viewPly === ply ? ' active' : ''}`;
    cell.title = `Move ${moveNumber} · ${color}`;
    cell.setAttribute('aria-label', `Move ${moveNumber}, ${color}: ${move.san}`);
    cell.setAttribute('aria-current', state.viewPly === ply ? 'step' : 'false');
    cell.innerHTML = '<span class="move-san"></span>';
    cell.firstChild.textContent = move.san;

    const review = state.reviewResults[i];
    if (review?.symbol) {
      const badge = document.createElement('span');
      badge.className = `tag-badge tag-${review.tag}`;
      badge.textContent = review.symbol;
      badge.setAttribute('aria-label', review.tag);
      cell.appendChild(badge);
    }
    cell.onclick = () => jumpToPly(ply);
    return cell;
  };

  for (let slot = 0; slot < total; slot += 2) {
    const row = document.createElement('div');
    row.className = 'move-row';
    const number = document.createElement('span');
    number.className = 'move-num';
    number.textContent = `${slot / 2 + 1}.`;
    row.appendChild(number);

    for (const s of [slot, slot + 1]) {
      const i = s - offset;
      if (i < 0) {
        const empty = document.createElement('span');
        empty.className = 'move-empty';
        empty.textContent = '...';
        row.appendChild(empty);
      } else if (i >= state.history.length) {
        row.appendChild(document.createElement('span'));
      } else {
        row.appendChild(cellAt(i, slot / 2 + 1, s % 2 ? 'Black' : 'White'));
      }
    }
    rows.push(row);
  }

  box.replaceChildren(...rows);
  box.scrollTop = scrollTop;
  const activeEl = box.querySelector('.move-cell.active');
  if (activeEl) {
    const boxRect = box.getBoundingClientRect();
    const activeRect = activeEl.getBoundingClientRect();
    if (activeRect.bottom > boxRect.bottom) {
      box.scrollTop += activeRect.bottom - boxRect.bottom;
    } else if (activeRect.top < boxRect.top) {
      box.scrollTop -= boxRect.top - activeRect.top;
    }
  }
}

function updatePlayerBars() {
  const presetText = el('difficultySelect').selectedOptions[0].textContent;
  const botAtTop = (state.humanSide === 'w' && !state.flipped) || (state.humanSide === 'b' && state.flipped);
  if (state.mode === 'review') {
    el('topName').textContent = state.flipped ? 'White' : 'Black';
    el('bottomName').textContent = state.flipped ? 'Black' : 'White';
    el('topTag').textContent = 'Review';
    el('bottomTag').textContent = 'Review';
  } else {
    el('topName').textContent = botAtTop ? 'Guitarfish Bot' : 'You';
    el('topTag').textContent = botAtTop ? presetText.split(' ')[0] : (state.humanSide === 'w' ? 'White' : 'Black');
    el('bottomName').textContent = botAtTop ? 'You' : 'Guitarfish Bot';
    el('bottomTag').textContent = botAtTop ? (state.humanSide === 'w' ? 'White' : 'Black') : presetText.split(' ')[0];
  }
  renderClocks();
}

function undoPlyCount() {
  if (state.history.length === 0) return 0;
  const desired = state.game.turn() === state.humanSide ? 2 : 1;
  return Math.min(desired, state.history.length);
}

function updateGameActions() {
  const activeGame = state.playStarted
    && state.mode === 'play'
    && !state.gameEnded
    && !state.game.isGameOver();
  el('undoBtn').disabled = !activeGame || state.botThinking || undoPlyCount() === 0;
  el('resignBtn').disabled = !activeGame;
}

function formatClock(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderClocks() {
  const topEl = el('topClock');
  const botEl = el('bottomClock');
  const clocksVisible = state.clocks.enabled && state.mode !== 'review';
  el('topPlayerBar').classList.toggle('clock-enabled', clocksVisible);
  if (!clocksVisible) {
    topEl.classList.add('hidden');
    botEl.classList.add('hidden');
    return;
  }
  topEl.classList.remove('hidden');
  botEl.classList.remove('hidden');
  const topIsBlack = !state.flipped;
  const turn = state.game.turn();

  const topMs = topIsBlack ? state.clocks.bMs : state.clocks.wMs;
  const botMs = topIsBlack ? state.clocks.wMs : state.clocks.bMs;
  topEl.textContent = formatClock(topMs);
  botEl.textContent = formatClock(botMs);

  topEl.classList.toggle('active', !state.game.isGameOver() && ((topIsBlack && turn === 'b') || (!topIsBlack && turn === 'w')));
  botEl.classList.toggle('active', !state.game.isGameOver() && ((topIsBlack && turn === 'w') || (!topIsBlack && turn === 'b')));
  topEl.classList.toggle('low', topMs < 15000);
  botEl.classList.toggle('low', botMs < 15000);
}

function startClockTicker() {
  clearInterval(state.clocks.timer);
  if (!state.clocks.enabled) return;
  state.clocks.lastTick = performance.now();
  state.clocks.timer = setInterval(() => {
    const now = performance.now();
    const dt = now - state.clocks.lastTick;
    state.clocks.lastTick = now;
    if (state.gameEnded || state.game.isGameOver() || state.mode !== 'play') return;
    if (state.game.turn() === 'w') state.clocks.wMs -= dt;
    else state.clocks.bMs -= dt;

    if (state.clocks.wMs <= 0 || state.clocks.bMs <= 0) {
      clearInterval(state.clocks.timer);
      const winner = state.clocks.wMs <= 0 ? 'Black wins (out of time)' : 'White wins (out of time)';
      state.gameEnded = true;
      state.gameGeneration++;
      state.botThinking = false;
      updateGameActions();
      setStatus(winner, 'ready');
      showToast(winner);
    }
    renderClocks();
  }, 150);
}

function checkGameStatus() {
  if (!state.game.isGameOver()) return false;
  clearInterval(state.clocks.timer);
  state.gameEnded = true;
  let msg = 'Draw';
  if (state.game.isCheckmate()) {
    const winner = state.game.turn() === 'w' ? 'b' : 'w';
    msg = winner === 'b' ? 'Black wins (checkmate)' : 'White wins (checkmate)';
    updateEvalBar(winner === 'w' ? 100000 : -100000, 'mate', 0);
  } else {
    updateEvalBar(0);
    if (state.game.isStalemate()) msg = 'Draw (stalemate)';
    else if (state.game.isThreefoldRepetition()) msg = 'Draw (threefold repetition)';
    else if (state.game.isInsufficientMaterial()) msg = 'Draw (insufficient material)';
  }
  updateGameActions();
  setStatus(msg, 'ready');
  showToast(msg);
  return true;
}

function commitMove(moveObj) {
  if (state.gameEnded) return false;
  // Keep the current continuation as a named branch, then continue from the viewed position.
  if (state.viewPly < state.history.length) {
    saveCurrentBranchContinuation(state.viewPly);
    state.history = state.history.slice(0, state.viewPly);
    state.game = getBoardAtPly(state.viewPly);
    state.reviewResults = [];
  }

  const prevTurn = state.game.turn();
  const moved = state.game.move(moveObj);
  if (!moved) return false;
  if (state.mode === 'play') state.playStarted = true;

  if (state.clocks.enabled && state.mode === 'play') {
    if (prevTurn === 'w') state.clocks.wMs += state.clocks.incMs;
    else state.clocks.bMs += state.clocks.incMs;
  }

  state.history = state.game.history({ verbose: true });
  state.viewPly = state.history.length;
  state.selectedSq = null;
  state.legalDests = [];
  state.liveArrow = null;
  clearBoardMarks();

  if (state.game.inCheck()) playSound('check');
  else if (moved.captured) playSound('capture');
  else playSound('move');

  renderBoard();
  checkGameStatus();

  if (state.mode === 'review' && el('liveAnalysisToggle').checked) {
    runLiveAnalysis();
  }
  return true;
}

function computeBotDelayMs(game, presetKey) {
  if (presetKey === 'boss') return 0;

  const legalCount = game.moves().length;
  if (legalCount <= 1) return Math.round(180 + Math.random() * 140);

  const ply = state.history.length;
  let minMs = 350;
  let maxMs = 950;

  if (ply < 8) {
    minMs = 240;
    maxMs = 620;
  } else if (game.inCheck() || legalCount >= 32) {
    minMs = 600;
    maxMs = 1550;
  } else if (legalCount <= 12) {
    minMs = 320;
    maxMs = 820;
  }

  if (ply >= 8 && (presetKey === 'elo2000' || presetKey === 'elo2200')) {
    minMs += 200;
    maxMs += 450;
  }

  let target = minMs + Math.random() * (maxMs - minMs);
  if (state.clocks.enabled) {
    const botMs = game.turn() === 'w' ? state.clocks.wMs : state.clocks.bMs;
    const budgetCap = Math.max(120, botMs * 0.08 + state.clocks.incMs * 0.45);
    target = Math.min(target, budgetCap);
  }

  return Math.round(target);
}

async function triggerBotMove() {
  if (state.botThinking || state.gameEnded || state.game.isGameOver() || state.mode !== 'play') return;
  if (state.game.turn() === state.humanSide) return;

  const generation = state.gameGeneration;
  state.botThinking = true;
  updateGameActions();
  setStatus('Bot is thinking...', 'thinking');

  try {
    await Promise.allSettled([client.readyPromise, state.liveAnalysisResetPromise]);
    if (
      generation !== state.gameGeneration
      || state.mode !== 'play'
      || state.gameEnded
      || state.game.isGameOver()
    ) return;

    const fen = state.game.fen();
    const histUci = getHistoryUciUpTo(state.history.length);
    const preset = el('difficultySelect').value;
    const targetDelayMs = computeBotDelayMs(state.game, preset);
    const startedAt = performance.now();

    let bestMoveUci = null;
    if (state.wasmReady) {
      const res = await client.playBot(fen, histUci, preset);
      if (generation !== state.gameGeneration) return;
      bestMoveUci = res.bestMove;
      const evalObj = res.eval || res;
      if (evalObj && evalObj.scoreValue !== undefined) {
        const stmTurn = state.game.turn();
        const whiteCp = stmTurn === 'w' ? evalObj.scoreValue : -evalObj.scoreValue;
        updateEvalBar(whiteCp, evalObj.scoreType, evalObj.scoreValue);
      }
    } else {
      // Lightweight fallback for trying the UI before building WASM.
      await new Promise((r) => setTimeout(r, 250));
      const all = state.game.moves({ verbose: true });
      const caps = all.filter((m) => m.captured);
      const pick = caps.length && Math.random() < 0.7 ? caps[0] : all[Math.floor(Math.random() * all.length)];
      bestMoveUci = pick.from + pick.to + (pick.promotion || '');
    }

    const remainingDelay = Math.max(0, targetDelayMs - (performance.now() - startedAt));
    if (remainingDelay > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingDelay));
    }

    if (
      generation === state.gameGeneration
      && bestMoveUci
      && state.mode === 'play'
      && !state.gameEnded
      && !state.game.isGameOver()
    ) {
      commitMove({
        from: bestMoveUci.slice(0, 2),
        to: bestMoveUci.slice(2, 4),
        promotion: bestMoveUci[4] || undefined,
      });
    }
  } catch (err) {
    if (generation === state.gameGeneration) console.error(err);
  } finally {
    if (generation === state.gameGeneration) {
      state.botThinking = false;
      updateGameActions();
    }
    if (generation === state.gameGeneration && !state.gameEnded && !state.game.isGameOver()) {
      setStatus(state.wasmReady ? 'Your turn' : 'Demo mode', state.wasmReady ? 'ready' : 'demo');
    }
  }
}

function askPromotion(color) {
  return new Promise((resolve) => {
    const modal = el('promotionModal');
    const grid = el('promoGrid');
    grid.innerHTML = '';
    for (const p of ['q', 'r', 'b', 'n']) {
      const btn = document.createElement('button');
      btn.className = 'promo-choice';
      btn.setAttribute('aria-label', `Promote to ${p}`);
      btn.appendChild(createPieceImage(color + p));
      btn.onclick = () => {
        modal.classList.add('hidden');
        resolve(p);
      };
      grid.appendChild(btn);
    }
    modal.classList.remove('hidden');
  });
}

async function tryUserMove(from, to) {
  if (state.botThinking || state.gameEnded) return;
  if (state.mode === 'play' && state.game.turn() !== state.humanSide) return;

  const generation = state.gameGeneration;
  const viewGame = getBoardAtPly(state.viewPly);
  const candidates = viewGame.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (candidates.length === 0) return;

  let promotion;
  if (candidates.some((m) => m.promotion)) {
    promotion = await askPromotion(viewGame.turn());
  }

  if (generation !== state.gameGeneration || state.gameEnded) return;
  if (commitMove({ from, to, promotion }) && state.mode === 'play' && !state.game.isGameOver()) {
    triggerBotMove();
  }
}

// Support drag-and-drop and tap-to-move on mouse and touch devices.
function setupBoardPointer() {
  const board = el('board');
  let dragFrom = null;
  let startX = 0;
  let startY = 0;
  let isDragging = false;
  let ghost = null;
  let tapMoveTarget = null;
  let markStart = null;

  const getSqAt = (clientX, clientY) => {
    const rect = board.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    const col = Math.floor(((clientX - rect.left) / rect.width) * 8);
    const row = Math.floor(((clientY - rect.top) / rect.height) * 8);
    const rankIdx = state.flipped ? row : 7 - row;
    const fileIdx = state.flipped ? 7 - col : col;
    return FILES[fileIdx] + (rankIdx + 1);
  };

  board.addEventListener('contextmenu', (e) => e.preventDefault());

  board.addEventListener('pointerdown', (e) => {
    if (e.button === 2) {
      e.preventDefault();
      markStart = getSqAt(e.clientX, e.clientY);
      return;
    }
    if (e.button !== 0) return;
    const sq = getSqAt(e.clientX, e.clientY);
    if (!sq) return;

    if (state.boardMarks.squares.length || state.boardMarks.arrows.length) {
      clearBoardMarks();
      renderOverlay();
    }
    if (state.gameEnded) return;

    if (state.selectedSq && state.legalDests.includes(sq)) {
      tapMoveTarget = sq;
      return;
    }

    const viewGame = getBoardAtPly(state.viewPly);
    if (state.mode === 'play' && (viewGame.turn() !== state.humanSide || state.botThinking || state.viewPly !== state.history.length)) {
      return;
    }

    const movesFromSq = viewGame.moves({ square: sq, verbose: true });
    if (movesFromSq.length === 0) {
      state.selectedSq = null;
      state.legalDests = [];
      renderBoard();
      return;
    }

    state.selectedSq = sq;
    state.legalDests = [...new Set(movesFromSq.map((m) => m.to))];
    dragFrom = sq;
    startX = e.clientX;
    startY = e.clientY;
    isDragging = false;
    renderBoard();
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragFrom) return;
    if (!isDragging && Math.hypot(e.clientX - startX, e.clientY - startY) > 6) {
      isDragging = true;
      const sqEl = board.querySelector(`[data-sq="${dragFrom}"] .piece-svg`);
      if (sqEl) {
        sqEl.classList.add('dim');
        ghost = document.createElement('div');
        ghost.className = 'drag-ghost';
        const sqRect = sqEl.closest('.sq')?.getBoundingClientRect();
        const sqSize = sqRect?.width || board.getBoundingClientRect().width / 8;
        ghost.style.width = `${sqSize}px`;
        ghost.style.height = `${sqSize}px`;
        ghost.innerHTML = sqEl.innerHTML;
        document.body.appendChild(ghost);
      }
    }
    if (ghost) {
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
    }
  });

  window.addEventListener('pointerup', (e) => {
    const dropSq = getSqAt(e.clientX, e.clientY);

    if (markStart) {
      const from = markStart;
      markStart = null;
      if (dropSq === from) toggleBoardMark(from);
      else if (dropSq) toggleBoardArrow(from, dropSq);
      return;
    }

    if (tapMoveTarget) {
      const from = state.selectedSq;
      const to = tapMoveTarget;
      tapMoveTarget = null;
      if (dropSq === to) tryUserMove(from, to);
      return;
    }

    if (!dragFrom) return;
    const from = dragFrom;
    dragFrom = null;

    if (ghost) {
      ghost.remove();
      ghost = null;
    }

    if (isDragging) {
      isDragging = false;
      board.querySelector(`[data-sq="${from}"] .piece-svg`)?.classList.remove('dim');
      if (dropSq && dropSq !== from && state.legalDests.includes(dropSq)) {
        tryUserMove(from, dropSq);
      } else {
        renderBoard();
      }
    }
  });

  window.addEventListener('pointercancel', () => {
    board.querySelector(`[data-sq="${dragFrom}"] .piece-svg`)?.classList.remove('dim');
    ghost?.remove();
    ghost = null;
    dragFrom = null;
    tapMoveTarget = null;
    markStart = null;
    isDragging = false;
    state.selectedSq = null;
    state.legalDests = [];
    renderBoard();
  });
}

function jumpToPly(ply) {
  state.viewPly = Math.max(0, Math.min(state.history.length, ply));
  state.selectedSq = null;
  state.legalDests = [];
  state.liveArrow = null;
  clearBoardMarks();

  if (state.viewPly > 0 && state.reviewResults[state.viewPly - 1]) {
    const rev = state.reviewResults[state.viewPly - 1];
    updateEvalBar(rev.whiteCp, rev.scoreType, rev.scoreValue);
  } else if (state.viewPly === 0 && state.reviewResults[0]) {
    updateEvalBar(state.reviewResults[0].beforeWhiteCp);
  }
  renderBoard();
  renderEvalChart();

  if (state.mode === 'review' && el('liveAnalysisToggle').checked) {
    runLiveAnalysis();
  }
}

function liveRequestIsCurrent(request) {
  return state.liveAnalysisTask === request
    && request.generation === state.liveAnalysisGeneration
    && state.viewPly === request.targetPly
    && state.mode === 'review'
    && el('liveAnalysisToggle').checked;
}

function formatPrincipalVariation(fen, pv) {
  const board = new Chess(fen);
  const formatted = [];

  for (const uci of (pv || '').trim().split(/\s+/).filter(Boolean)) {
    const turn = board.turn();
    const moveNumber = board.moveNumber();
    let move;
    try {
      move = board.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4],
      });
    } catch {
      break;
    }
    if (!move) break;
    const prefix = turn === 'w' ? `${moveNumber}. ` : formatted.length === 0 ? `${moveNumber}... ` : '';
    formatted.push(`${prefix}${move.san}`);
  }
  return formatted.join(' ');
}

function restoreReviewedEvaluation() {
  const result = state.viewPly > 0 ? state.reviewResults[state.viewPly - 1] : null;
  if (result) {
    updateEvalBar(result.whiteCp, result.scoreType, result.scoreValue);
    return;
  }
  if (state.viewPly === 0 && state.reviewResults[0]) {
    updateEvalBar(state.reviewResults[0].beforeWhiteCp);
    return;
  }

  const board = getBoardAtPly(state.viewPly);
  if (board.isCheckmate()) {
    const winner = board.turn() === 'w' ? 'b' : 'w';
    updateEvalBar(winner === 'w' ? 100000 : -100000, 'mate', 0);
  } else {
    updateEvalBar(0);
  }
}

function cancelLiveAnalysis({ resetWorker = false, message = 'Live analysis is off.' } = {}) {
  const hadActiveSearch = Boolean(state.liveAnalysisTask);
  state.liveAnalysisGeneration++;
  state.liveAnalysisTask = null;
  state.queuedLiveAnalysis = null;
  state.liveArrow = null;
  el('engineStats').textContent = 'd0 · 0 kN/s';
  el('livePvLine').textContent = message;
  restoreReviewedEvaluation();
  renderOverlay();

  if (!resetWorker || !hadActiveSearch) return Promise.resolve();

  state.wasmReady = false;
  const resetPromise = client.hardReset()
    .then(() => { state.wasmReady = true; })
    .catch((error) => {
      state.wasmReady = false;
      console.error('Failed to restart the WASM engine after stopping live analysis:', error);
      el('engineStats').textContent = 'Engine unavailable';
      el('livePvLine').textContent = 'Could not restart the engine. Reload the page to try again.';
      showToast('Live analysis could not restart.');
    });
  state.liveAnalysisResetPromise = resetPromise;
  return resetPromise.finally(() => {
    if (state.liveAnalysisResetPromise === resetPromise) state.liveAnalysisResetPromise = null;
  });
}

function reportLiveAnalysisResult(request, result) {
  if (!liveRequestIsCurrent(request) || !result?.bestMove) return;

  const whiteCp = request.board.turn() === 'w' ? result.scoreValue : -result.scoreValue;
  updateEvalBar(whiteCp, result.scoreType, result.scoreValue);
  el('engineStats').textContent = `d${result.depth} · ${Math.round((result.nps || 0) / 1000)} kN/s`;
  el('livePvLine').textContent = formatPrincipalVariation(request.fen, result.pv || result.bestMove) || result.bestMove;
  state.liveArrow = { from: result.bestMove.slice(0, 2), to: result.bestMove.slice(2, 4) };
  renderOverlay();
}

async function startLiveAnalysis(request) {
  state.liveAnalysisTask = request;
  el('engineStats').textContent = 'Thinking...';
  el('livePvLine').textContent = 'Analyzing the current position...';

  try {
    const result = await client.analyze(request.fen, request.historyMoves, { movetimeMs: 1500 }, (info) => {
      if (!liveRequestIsCurrent(request)) return;
      const whiteCp = request.board.turn() === 'w' ? info.scoreValue : -info.scoreValue;
      updateEvalBar(whiteCp, info.scoreType, info.scoreValue);
      el('engineStats').textContent = `d${info.depth} · ${Math.round((info.nps || 0) / 1000)} kN/s`;
      el('livePvLine').textContent = formatPrincipalVariation(request.fen, info.pv || info.bestMove) || info.bestMove;
      if (info.bestMove) {
        state.liveArrow = { from: info.bestMove.slice(0, 2), to: info.bestMove.slice(2, 4) };
        renderOverlay();
      }
    });
    reportLiveAnalysisResult(request, result);
  } catch (error) {
    if (liveRequestIsCurrent(request)) {
      console.error('Live analysis failed:', error);
      el('engineStats').textContent = 'Analysis failed';
      el('livePvLine').textContent = `Live analysis failed: ${error.message || error}`;
      showToast('Live analysis failed. Check the browser console for details.');
    }
  } finally {
    if (state.liveAnalysisTask === request) state.liveAnalysisTask = null;
    const queued = state.queuedLiveAnalysis;
    state.queuedLiveAnalysis = null;
    if (
      queued
      && queued.generation === state.liveAnalysisGeneration
      && queued.targetPly === state.viewPly
      && state.mode === 'review'
      && el('liveAnalysisToggle').checked
    ) {
      startLiveAnalysis(queued);
    }
  }
}

function runLiveAnalysis() {
  if (state.mode !== 'review') return;
  if (!state.wasmReady) {
    const targetPly = state.viewPly;
    const readyPromise = state.liveAnalysisResetPromise || client.readyPromise;
    el('engineStats').textContent = state.liveAnalysisResetPromise ? 'Restarting...' : 'Starting...';
    readyPromise.then(() => {
      if (
        state.wasmReady
        && state.mode === 'review'
        && el('liveAnalysisToggle').checked
        && state.viewPly === targetPly
      ) runLiveAnalysis();
    }).catch((error) => {
      if (
        state.mode === 'review'
        && el('liveAnalysisToggle').checked
        && state.viewPly === targetPly
      ) {
        console.error('WASM engine is unavailable for live analysis:', error);
        el('engineStats').textContent = 'Engine unavailable';
        el('livePvLine').textContent = 'The WASM engine is not ready.';
      }
    });
    return;
  }

  const targetPly = state.viewPly;
  const board = getBoardAtPly(targetPly);
  if (board.isGameOver()) {
    el('liveAnalysisToggle').checked = false;
    cancelLiveAnalysis({
      resetWorker: Boolean(state.liveAnalysisTask),
      message: 'This position is over; there are no legal moves to analyze.',
    });
    el('engineStats').textContent = 'Game over';
    const winner = board.isCheckmate() ? (board.turn() === 'w' ? 'b' : 'w') : null;
    if (winner) updateEvalBar(winner === 'w' ? 100000 : -100000, 'mate', 0);
    else updateEvalBar(0);
    return;
  }

  const fen = board.fen();
  const active = state.liveAnalysisTask;
  if (active && active.fen === fen && active.generation === state.liveAnalysisGeneration) return;

  const request = {
    generation: ++state.liveAnalysisGeneration,
    targetPly,
    fen,
    board,
    historyMoves: getHistoryUciUpTo(targetPly),
  };
  if (active) {
    state.queuedLiveAnalysis = request;
    el('engineStats').textContent = 'Queued...';
    el('livePvLine').textContent = 'Waiting for the engine to finish the previous position...';
    return;
  }
  startLiveAnalysis(request);
}

function renderEvalChart() {
  const svg = el('evalChartSvg');
  if (!state.reviewResults.some(Boolean)) {
    svg.classList.add('hidden');
    el('evalChartHeading').classList.add('hidden');
    return;
  }
  svg.classList.remove('hidden');
  el('evalChartHeading').classList.remove('hidden');
  const w = 320;
  const h = 76;
  const mid = h / 2;
  const n = state.reviewResults.length;
  let last = {
    cp: state.reviewResults[0]?.beforeWhiteCp || 0,
    type: state.reviewResults[0]?.beforeScoreType || 'cp',
    value: state.reviewResults[0]?.beforeScoreValue || 0,
  };
  const points = [{ ply: 0, ...last }];
  for (let i = 0; i < n; i++) {
    const result = state.reviewResults[i];
    if (result) last = { cp: result.whiteCp, type: result.scoreType, value: result.scoreValue };
    points.push({ ply: i + 1, ...last });
  }
  const toY = ({ cp, type }) => {
    const graphCp = type === 'mate'
      ? Math.sign(cp) * 700
      : cp;
    const clamped = Math.max(-700, Math.min(700, graphCp));
    return mid - (clamped / 700) * (mid - 7);
  };
  const plotPoints = points.map(({ ply, ...score }) => {
    const x = (ply / n) * w;
    return { x, y: toY(score) };
  });
  const pointList = plotPoints.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `0,${mid} ${pointList} ${w},${mid}`;
  const markers = state.reviewResults.map((result, index) => {
    if (!result || !['brilliant', 'great', 'inaccuracy', 'mistake', 'blunder'].includes(result.tag)) return '';
    const point = plotPoints[index + 1];
    const move = state.history[index];
    const label = `Move ${index + 1}: ${move?.san || result.playedMove}, ${result.tag}`;
    return `<circle class="eval-marker eval-marker-${result.tag}" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3" fill="${TAG_COLORS[result.tag]}" data-ply="${index + 1}" tabindex="0" role="button" aria-label="${label}"><title>${label}</title></circle>`;
  }).join('');
  const currentPoint = plotPoints[Math.max(0, Math.min(n, state.viewPly))];
  svg.innerHTML = `
    <line x1="0" y1="${mid}" x2="${w}" y2="${mid}" stroke="#444038" stroke-width="1" />
    <polygon points="${area}" fill="rgba(238, 238, 210, 0.25)" />
    <polyline points="${pointList}" fill="none" stroke="#81b64c" stroke-width="2" />
    <line x1="${currentPoint.x.toFixed(1)}" y1="2" x2="${currentPoint.x.toFixed(1)}" y2="${h - 2}" stroke="#81b64c" stroke-width="1" opacity="0.8" pointer-events="none" />
    ${markers}
  `;

  svg.onclick = (e) => {
    const marker = e.target.closest('[data-ply]');
    if (marker) {
      jumpToPly(Number(marker.dataset.ply));
      return;
    }
    const rect = svg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    jumpToPly(Math.round(ratio * n));
  };
  svg.onkeydown = (e) => {
    const marker = e.target.closest('[data-ply]');
    if (marker && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      jumpToPly(Number(marker.dataset.ply));
    }
  };
}

async function startFullGameReview() {
  if (!state.wasmReady) {
    showToast('Build WASM to review a full game.');
    return;
  }
  if (state.history.length === 0) {
    showToast('There are no moves to analyze yet.');
    return;
  }

  el('liveAnalysisToggle').checked = false;
  await cancelLiveAnalysis({ resetWorker: true, message: 'Live analysis paused for game review.' });
  el('startReviewBtn').classList.add('hidden');
  el('cancelReviewBtn').classList.remove('hidden');
  el('reviewProgressWrap').classList.remove('hidden');
  el('accuracyBox').classList.add('hidden');
  el('classSummary').classList.add('hidden');

  const g = new Chess(state.initialFen);
  const isStart = state.initialFen === START_FEN;
  const uci = state.history.map((move) => move.from + move.to + (move.promotion || ''));
  const positions = state.history.map((move, i) => {
    const inCheck = g.isCheck();
    const forced = g.moves().length <= 1;
    const freeCapture = move.captured
      && move.captured !== 'p'
      && g.attackers(move.to, move.color).length
      > g.attackers(move.to, move.color === 'w' ? 'b' : 'w').length;
    g.move(move.san);
    const checkmateAfter = g.isCheckmate();
    return {
      fen: move.before,
      historyMoves: isStart ? uci.slice(0, i) : [],
      afterFen: move.after,
      afterHistoryMoves: isStart ? uci.slice(0, i + 1) : [],
      playedMove: uci[i],
      turn: move.color,
      inCheck,
      forced,
      isPromotion: Boolean(move.promotion),
      freeCapture,
      checkmateAfter,
      drawAfter: !checkmateAfter && g.isDraw(),
    };
  });

  state.reviewResults = new Array(positions.length);

  try {
    const res = await client.reviewGame(positions, (prog) => {
      state.activeReviewId = prog.id;
      state.reviewResults[prog.item.index] = prog.item;
      const pct = Math.round((prog.done / prog.total) * 100);
      el('reviewProgressFill').style.width = `${pct}%`;
      el('reviewProgressText').textContent = `${prog.done}/${prog.total}`;
      renderMoveList();
      renderEvalChart();
    });

    if (!res.cancelled) {
      state.reviewResults = res.items;
      el('whiteAccText').textContent = `${res.summary.whiteAccuracy.toFixed(1)}%`;
      el('blackAccText').textContent = `${res.summary.blackAccuracy.toFixed(1)}%`;
      el('accuracyBox').classList.remove('hidden');

      const counts = { brilliant: 0, great: 0, best: 0, okay: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
      for (const it of res.items) {
        if (it && counts[it.tag] !== undefined) counts[it.tag]++;
      }
      const labels = [
        ['brilliant', '!! Brilliant'],
        ['great', '! Great'],
        ['best', '★ Best'],
        ['okay', '✓ Okay'],
        ['inaccuracy', '?! Inaccuracy'],
        ['mistake', '? Mistake'],
        ['blunder', '?? Blunder'],
      ];
      el('classSummary').innerHTML = labels
        .filter(([k]) => counts[k] > 0)
        .map(([k, txt]) => `<span class="class-chip" style="color:${TAG_COLORS[k]}">${txt}: ${counts[k]}</span>`)
        .join('');
      el('classSummary').classList.remove('hidden');

      renderEvalChart();
      jumpToPly(state.viewPly || state.history.length);
      showToast('Analysis complete!');
    }
  } catch (err) {
    showToast('Analysis stopped.');
  } finally {
    el('startReviewBtn').classList.remove('hidden');
    el('cancelReviewBtn').classList.add('hidden');
    state.activeReviewId = null;
  }
}

function startNewGame() {
  clearInterval(state.clocks.timer);
  state.gameGeneration++;
  state.botThinking = false;
  state.playStarted = true;
  state.gameEnded = false;
  const sideChoice = el('sideSelect').value;
  state.humanSide = sideChoice === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : sideChoice;
  state.flipped = state.humanSide === 'b';
  state.initialFen = START_FEN;
  state.game = new Chess();
  state.history = [];
  state.branches = [];
  state.viewPly = 0;
  state.selectedSq = null;
  state.legalDests = [];
  state.liveArrow = null;
  clearBoardMarks();
  state.reviewResults = [];
  el('accuracyBox').classList.add('hidden');
  el('classSummary').classList.add('hidden');
  renderEvalChart();

  const timeVal = el('timeSelect').value;
  if (timeVal === 'none') {
    state.clocks.enabled = false;
  } else {
    const [baseSec, incSec] = timeVal.split('+').map(Number);
    state.clocks.enabled = true;
    state.clocks.wMs = baseSec * 1000;
    state.clocks.bMs = baseSec * 1000;
    state.clocks.incMs = incSec * 1000;
    startClockTicker();
  }

  if (state.wasmReady) {
    client.clearHash().catch((error) => {
      console.error('Failed to clear the engine hash:', error);
      showToast('Could not clear the engine hash.');
    });
  }
  updateEvalBar(0);
  renderBoard();

  if (state.mode === 'play' && state.humanSide === 'b') {
    triggerBotMove();
  } else {
    setStatus(state.wasmReady ? 'Your turn' : 'Demo mode', state.wasmReady ? 'ready' : 'demo');
  }
}

function switchMode(mode) {
  if (state.mode !== mode && state.botThinking) {
    state.gameGeneration++;
    state.botThinking = false;
  }
  if (mode === 'review' && state.mode !== 'review') {
    clearInterval(state.clocks.timer);
    state.playStarted = false;
    state.gameEnded = false;
    state.initialFen = START_FEN;
    state.game = new Chess();
    state.history = [];
    state.branches = [];
    state.viewPly = 0;
    state.selectedSq = null;
    state.legalDests = [];
    state.liveArrow = null;
    clearBoardMarks();
    state.reviewResults = [];
    el('accuracyBox').classList.add('hidden');
    el('classSummary').classList.add('hidden');
  }
  if (state.mode === 'review' && mode !== 'review') {
    el('liveAnalysisToggle').checked = false;
    cancelLiveAnalysis({ resetWorker: true, message: 'Live analysis stopped.' });
  }
  state.mode = mode;
  el('modePlayBtn').classList.toggle('active', mode === 'play');
  el('modeReviewBtn').classList.toggle('active', mode === 'review');
  el('playControls').classList.toggle('hidden', mode !== 'play');
  el('reviewControls').classList.toggle('hidden', mode !== 'review');
  renderBoard();

  if (mode === 'review') {
    setStatus(state.wasmReady ? 'Analysis mode' : 'Demo mode', state.wasmReady ? 'ready' : 'demo');
  } else if (!state.gameEnded && !state.game.isGameOver()) {
    if (state.botThinking) {
      setStatus('Bot is thinking...', 'thinking');
    } else if (state.playStarted && state.game.turn() !== state.humanSide) {
      triggerBotMove();
    } else {
      setStatus(state.playStarted ? 'Your turn' : 'Ready for a new game', state.wasmReady ? 'ready' : 'demo');
    }
  }
}

function bindEvents() {
  el('modePlayBtn').onclick = () => switchMode('play');
  el('modeReviewBtn').onclick = () => switchMode('review');
  el('branchesBtn').onclick = () => {
    el('branchPanel').classList.toggle('hidden');
  };
  el('newGameBtn').onclick = startNewGame;
  el('flipBtn').onclick = () => { state.flipped = !state.flipped; renderBoard(); };
  el('themeSelect').onchange = (e) => { el('board').className = `board theme-${e.target.value}`; };
  el('soundToggle').onclick = (e) => {
    state.soundOn = !state.soundOn;
    e.target.classList.toggle('active', state.soundOn);
    e.target.textContent = state.soundOn ? '🔊' : '🔇';
  };

  el('undoBtn').onclick = () => {
    if (state.botThinking || state.gameEnded || !state.playStarted || state.mode !== 'play') return;
    const steps = undoPlyCount();
    if (steps === 0) return;
    for (let i = 0; i < steps; i++) state.game.undo();
    state.history = state.game.history({ verbose: true });
    state.viewPly = state.history.length;
    state.selectedSq = null;
    state.legalDests = [];
    clearBoardMarks();
    renderBoard();
    refreshPlayEvaluation();
  };

  el('resignBtn').onclick = () => {
    if (!state.playStarted || state.gameEnded || state.game.isGameOver() || state.mode !== 'play') return;
    clearInterval(state.clocks.timer);
    state.gameGeneration++;
    state.botThinking = false;
    state.gameEnded = true;
    const msg = state.humanSide === 'w' ? 'You resigned — Black wins' : 'You resigned — White wins';
    updateGameActions();
    setStatus(msg, 'ready');
    showToast(msg);
  };

  el('btnFirst').onclick = () => jumpToPly(0);
  el('btnPrev').onclick = () => jumpToPly(state.viewPly - 1);
  el('btnNext').onclick = () => jumpToPly(state.viewPly + 1);
  el('btnLast').onclick = () => jumpToPly(state.history.length);

  document.addEventListener('keydown', (e) => {
    if (['TEXTAREA', 'INPUT', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') jumpToPly(state.viewPly - 1);
    else if (e.key === 'ArrowRight') jumpToPly(state.viewPly + 1);
    else if (e.key === 'ArrowUp') jumpToPly(0);
    else if (e.key === 'ArrowDown') jumpToPly(state.history.length);
  });

  el('liveAnalysisToggle').onchange = (e) => {
    if (e.target.checked) runLiveAnalysis();
    else cancelLiveAnalysis({ resetWorker: true });
  };

  el('startReviewBtn').onclick = startFullGameReview;
  el('cancelReviewBtn').onclick = () => {
    client.hardReset().then(() => { state.wasmReady = true; }).catch(() => { });
  };

  el('copyFenBtn').onclick = () => {
    navigator.clipboard?.writeText(getBoardAtPly(state.viewPly).fen());
    showToast('FEN copied!');
  };
  el('copyPgnBtn').onclick = () => {
    navigator.clipboard?.writeText(state.game.pgn());
    showToast('PGN copied!');
  };

  el('openImportBtn').onclick = () => el('pasteModal').classList.remove('hidden');
  el('closeImportBtn').onclick = () => el('pasteModal').classList.add('hidden');
  el('loadImportBtn').onclick = () => {
    const raw = el('pasteInput').value.trim();
    if (!raw) return;
    const testGame = new Chess();
    let loaded = false;
    try {
      testGame.load(raw);
      state.initialFen = testGame.fen();
      loaded = true;
    } catch {
      try {
        testGame.loadPgn(raw);
        const hdr = testGame.header();
        state.initialFen = hdr.FEN || START_FEN;
        loaded = true;
      } catch { loaded = false; }
    }
    if (!loaded) {
      showToast('Invalid FEN or PGN!');
      return;
    }
    el('liveAnalysisToggle').checked = false;
    cancelLiveAnalysis({ resetWorker: true, message: 'Live analysis stopped for the imported game.' });
    state.gameGeneration++;
    state.botThinking = false;
    state.playStarted = false;
    state.gameEnded = testGame.isGameOver();
    state.game = testGame;
    state.history = testGame.history({ verbose: true });
    state.viewPly = state.history.length;
    state.reviewResults = [];
    state.liveArrow = null;
    clearBoardMarks();
    el('pasteModal').classList.add('hidden');
    el('accuracyBox').classList.add('hidden');
    el('classSummary').classList.add('hidden');
    renderEvalChart();
    switchMode('review');
    renderBoard();
    showToast(`Loaded ${state.history.length} moves!`);
  };
}

setupBoardPointer();
bindEvents();
renderBoard();
void preloadCrispPieces();

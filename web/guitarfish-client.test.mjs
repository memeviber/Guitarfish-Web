import assert from 'node:assert/strict';
import test from 'node:test';
import { GuitarfishClient } from './guitarfish-client.js';

function makeReviewClient(secondScore, afterScore = -100, beforeScore = 100) {
  const client = Object.create(GuitarfishClient.prototype);
  client.readyPromise = Promise.resolve();
  client.nextId = 1;
  client.analyze = async (_fen, _history, options) => {
    if (options.rootMoves) {
      return { bestMove: options.rootMoves[0], scoreType: 'cp', scoreValue: secondScore };
    }
    if (_fen === 'before') {
      return { bestMove: 'best', scoreType: 'cp', scoreValue: beforeScore };
    }
    return { bestMove: 'reply', scoreType: 'cp', scoreValue: afterScore };
  };
  client.legalMoves = async () => ['best', 'alternative'];
  client.evalSacrifice = async () => ({ isPieceSacrifice: true });
  return client;
}

const position = (overrides = {}) => ({
  fen: 'before',
  afterFen: 'after',
  historyMoves: [],
  afterHistoryMoves: ['best'],
  playedMove: 'best',
  turn: 'w',
  ...overrides,
});

test('marks a sound sacrifice brilliant only when the best move is critical', async () => {
  const result = await makeReviewClient(-100).reviewGame([position()]);

  assert.equal(result.items[0].tag, 'brilliant');
});

test('does not mark a sacrifice brilliant when the alternative is nearly as good', async () => {
  const result = await makeReviewClient(50).reviewGame([position()]);

  assert.equal(result.items[0].tag, 'best');
});

test('does not mark a sacrifice brilliant in a lost or already-winning position', async (t) => {
  await t.test('the resulting position is losing', async () => {
    const result = await makeReviewClient(-100, 200).reviewGame([position()]);
    assert.notEqual(result.items[0].tag, 'brilliant');
  });

  await t.test('the position is already winning', async () => {
    const result = await makeReviewClient(-100, -800, 800).reviewGame([position()]);
    assert.notEqual(result.items[0].tag, 'brilliant');
  });
});

test('does not mark forced moves or free captures brilliant', async (t) => {
  await t.test('forced move', async () => {
    const result = await makeReviewClient(-100).reviewGame([position({ forced: true })]);
    assert.equal(result.items[0].tag, 'best');
  });

  await t.test('free capture', async () => {
    const result = await makeReviewClient(-100).reviewGame([position({ freeCapture: true })]);
    assert.equal(result.items[0].tag, 'best');
  });
});

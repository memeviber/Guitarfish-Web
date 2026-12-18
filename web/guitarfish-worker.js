let engine = null;

const handlers = {
  async init({ wasmJsUrl = './pkg/guitarfish_wasm.js', wasmUrl, hashMb = 32 }) {
    const mod = await import(wasmJsUrl);
    await mod.default(wasmUrl);
    engine = new mod.WasmEngine(hashMb);
    return true;
  },
  search: (p, id) => engine.search(p.fen, p.historyMoves || [], p.options || {},
    (info) => self.postMessage({ type: 'info', id, payload: info })),
  legalMoves: (p) => engine.legalMoves(p.fen),
  evalSacrifice: (p) => engine.evalSacrifice(p.fen, p.moveUci),
  setHash: (p) => (engine.setHash(p.hashMb), true),
  clearHash: () => (engine.clearHash(), true),
};

self.onmessage = async ({ data: { id, type, payload = {} } = {} }) => {
  try {
    if (!Object.hasOwn(handlers, type)) throw new Error(`Unknown worker request: ${type}`);
    if (type !== 'init' && !engine) throw new Error('WASM engine is not initialized');
    self.postMessage({ type: 'result', id, payload: await handlers[type](payload, id) });
  } catch (error) {
    self.postMessage({ type: 'error', id, error: error?.message || String(error) });
  }
};
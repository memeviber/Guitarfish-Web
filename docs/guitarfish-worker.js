let engine = null;

const handlers = {
  async init({ wasmJsUrl = './pkg/guitarfish_wasm.js', wasmUrl, hashMb = 32, model = 'mini' }) {
    const mod = await import(wasmJsUrl);
    await mod.default(wasmUrl);
    let modelBytes;
    if (model === 'full') {
      const modelUrl = new URL('../models/guitarfish_v9.gfnet', self.location.href);
      const response = await fetch(modelUrl);
      if (!response.ok) throw new Error(`Could not load full engine model (${response.status})`);
      modelBytes = new Uint8Array(await response.arrayBuffer());
    }
    engine = new mod.WasmEngine(hashMb, modelBytes);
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
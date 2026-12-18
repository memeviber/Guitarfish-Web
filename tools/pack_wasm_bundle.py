from pathlib import Path
import base64


ROOT = Path(__file__).resolve().parents[1]
PKG_DIR = ROOT / "docs" / "pkg"
GLUE_PATH = PKG_DIR / "guitarfish_wasm.js"
WASM_PATH = PKG_DIR / "guitarfish_wasm_bg.wasm"
MODEL_PATH = ROOT / "models" / "guitarfish_v9.gfnet"
LIBRARY_PATH = ROOT / "docs" / "guitarfish-wasm.bundle.js"
WORKER_PATH = ROOT / "docs" / "guitarfish-worker.bundle.js"


glue = GLUE_PATH.read_text(encoding="utf-8")
wasm = WASM_PATH.read_bytes()
encoded = base64.b64encode(wasm).decode("ascii")
full_model = MODEL_PATH.read_bytes()
encoded_full_model = base64.b64encode(full_model).decode("ascii")

embedded_header = f"""
// Embedded by tools/pack_wasm_bundle.py. This module contains the complete
// Guitarfish WebAssembly binary and no longer fetches a separate .wasm file.
const __wbg_embedded_wasm_base64 = "{encoded}";

function __wbg_embedded_wasm_bytes() {{
    const binary = atob(__wbg_embedded_wasm_base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {{
        bytes[i] = binary.charCodeAt(i);
    }}
    return bytes;
}}
"""

glue = glue.replace(
    "/* @ts-self-types=\"./guitarfish_wasm.d.ts\" */",
    "/* @ts-self-types=\"./pkg/guitarfish_wasm.d.ts\" */",
    1,
)
glue = embedded_header + "\n" + glue
glue = glue.replace(
    "    if (!(module instanceof WebAssembly.Module)) {\n",
    "    if (module === undefined) {\n"
    "        module = __wbg_embedded_wasm_bytes();\n"
    "    }\n"
    "    if (!(module instanceof WebAssembly.Module)) {\n",
    1,
)
glue = glue.replace(
    "    if (module_or_path === undefined) {\n"
    "        module_or_path = new URL('guitarfish_wasm_bg.wasm', import.meta.url);\n"
    "    }\n",
    "    if (module_or_path === undefined) {\n"
    "        module_or_path = __wbg_embedded_wasm_bytes();\n"
    "    }\n",
    1,
)

LIBRARY_PATH.write_text(glue, encoding="utf-8")

worker_handler = r"""

let engine = null;
const __guitarfish_full_model_base64 = "__GFNET_FULL_MODEL_BASE64__";

function __guitarfish_full_model_bytes() {
  const binary = atob(__guitarfish_full_model_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const handlers = {
  async init({ wasmUrl, hashMb = 32, model = 'mini' }) {
    await __wbg_init(wasmUrl);
    let modelBytes;
    if (model === 'full') {
      modelBytes = __guitarfish_full_model_bytes();
    }
    engine = new WasmEngine(hashMb, modelBytes);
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
"""

worker_handler = worker_handler.replace("__GFNET_FULL_MODEL_BASE64__", encoded_full_model, 1)
WORKER_PATH.write_text(glue + worker_handler, encoding="utf-8")
print(f"Created {LIBRARY_PATH} ({LIBRARY_PATH.stat().st_size} bytes)")
print(f"Created {WORKER_PATH} ({WORKER_PATH.stat().st_size} bytes)")

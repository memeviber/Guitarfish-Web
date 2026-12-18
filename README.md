# Guitarfish WebAssembly

Single-threaded WebAssembly chess engine for the browser, built with Rust.
The V9 Mini NNUE network (128-wide, approximately 3 MB) is embedded in the
library by default. The web app also offers the larger V9 Full network
(approximately 6 MB); it is downloaded from `models/guitarfish_v9.gfnet` only
when selected, and the engine restarts with that network.

## Build

Install the `wasm32-unknown-unknown` Rust target and `wasm-pack`, then run:

```powershell
$env:RUSTFLAGS = "-C target-feature=+simd128 -C link-args=-zstack-size=4194304"
wasm-pack build --target web --out-dir web/pkg
```

The generated module exports `WasmEngine`, including legal move generation,
search with per-depth info callbacks, transposition-table management, and
sacrifice evaluation. The static frontend is in `web/`.

Run the library tests with `cargo test --lib`.

## Single-file browser bundle

To embed the generated `.wasm` binary directly into JavaScript, run:

```powershell
python tools/pack_wasm_bundle.py
```

This creates:

- `docs/guitarfish-wasm.bundle.js`: standalone wasm-bindgen module.
- `docs/guitarfish-worker.bundle.js`: standalone Web Worker plus embedded WASM.

The static app uses `guitarfish-worker.bundle.js`, so deployment requires no
separate `.wasm` file, model download, or wasm MIME configuration. The worker
bundle embeds both the V9 Mini and V9 Full models; Mini remains the default.
Embedding Full adds about 8 MB to the generated worker bundle. The existing
`docs/pkg` output remains available for package consumers.

The project is licensed under Apache License 2.0. Third-party notices and
dependency license information are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

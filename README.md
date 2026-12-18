# Guitarfish WebAssembly

Single-threaded WebAssembly chess engine for the browser, built with Rust.
The V9 Mini NNUE network (128-wide, approximately 3 MB) is embedded in the
library to keep the browser download lightweight.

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

The project is licensed under Apache License 2.0. Third-party notices and
dependency license information are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

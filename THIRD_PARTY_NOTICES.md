# Third-party notices

This file lists third-party software and assets referenced, generated, or
included by this project. The project source and its V9 NNUE model are licensed
under Apache License 2.0; see [LICENSE](LICENSE). That license applies to
first-party work only; third-party components below remain under their
respective licenses and are not relicensed by this project.

## Browser frontend

### chess.js

[`web/app.js`](web/app.js) loads `chess.js` version 1.4.0 from jsDelivr, with
the same package/version as an esm.sh fallback. The package is Copyright (c)
2025 Jeff Hlywa and is licensed under the BSD 2-Clause License. The complete
license text is in [LICENSE-CHESSJS-BSD-2](LICENSE-CHESSJS-BSD-2).

- Source: https://github.com/jhlywa/chess.js/tree/v1.4.0
- Package license: https://github.com/jhlywa/chess.js/blob/v1.4.0/LICENSE

### Chess-piece artwork

[`web/app.js`](web/app.js) requests the Cburnett SVG chess-piece set from
Lichess's static assets at runtime; the SVG files are not vendored in this
repository. The artwork is attributed to Colin M. L. Burnett (Cburnett).
The corresponding Wikimedia Commons source file, `Chess_klt45.svg`, lists
CC BY-SA 3.0 among its licenses. This project uses that license for the
attribution notice below; the frontend does not modify the SVG artwork.

- Sample asset served at:
  https://lichess1.org/assets/piece/cburnett/wK.svg
- Lichess source directory:
  https://github.com/lichess-org/lila/tree/master/public/piece/cburnett
- Author/source-file information:
  https://commons.wikimedia.org/wiki/File:Chess_klt45.svg
- License: https://creativecommons.org/licenses/by-sa/3.0/

Attribution: “Cburnett chess-piece artwork by Colin M. L. Burnett, served by
Lichess”; licensed under CC BY-SA 3.0. No changes were made by this project.
If the SVGs are downloaded, cached, or redistributed with a deployment, retain
this attribution and comply with the license.

### CSS and fonts

[`web/style.css`](web/style.css) is project code under Apache License 2.0.
It bundles no third-party stylesheet, webfont, or font file. Its font-family
declarations are system-font fallbacks supplied by the user's operating
system.

## Rust and generated WebAssembly

The generated `web/pkg/guitarfish_wasm.js` glue and the WebAssembly binary are
built from the Rust dependency graph in `Cargo.lock`. The package versions and
license expressions below are those resolved for this source snapshot. For
crates offering `MIT OR Apache-2.0` (in either order), this project relies on
the Apache-2.0 option; its complete license text is [LICENSE](LICENSE).

| Crate | Version | Declared license |
| --- | --- | --- |
| [bumpalo](https://crates.io/crates/bumpalo/3.20.4) | 3.20.4 | MIT OR Apache-2.0 |
| [cfg-if](https://crates.io/crates/cfg-if/1.0.5) | 1.0.5 | MIT OR Apache-2.0 |
| [cozy-chess](https://crates.io/crates/cozy-chess/0.3.4) | 0.3.4 | MIT |
| [cozy-chess-types](https://crates.io/crates/cozy-chess-types/0.2.2) | 0.2.2 | MIT |
| [futures-core](https://crates.io/crates/futures-core/0.3.34) | 0.3.34 | MIT OR Apache-2.0 |
| [futures-task](https://crates.io/crates/futures-task/0.3.34) | 0.3.34 | MIT OR Apache-2.0 |
| [futures-util](https://crates.io/crates/futures-util/0.3.34) | 0.3.34 | MIT OR Apache-2.0 |
| [js-sys](https://crates.io/crates/js-sys/0.3.107) | 0.3.107 | MIT OR Apache-2.0 |
| [pin-project-lite](https://crates.io/crates/pin-project-lite/0.2.19) | 0.2.19 | Apache-2.0 OR MIT |
| [proc-macro2](https://crates.io/crates/proc-macro2/1.0.107) | 1.0.107 | MIT OR Apache-2.0 |
| [quote](https://crates.io/crates/quote/1.0.47) | 1.0.47 | MIT OR Apache-2.0 |
| [rustversion](https://crates.io/crates/rustversion/1.0.23) | 1.0.23 | MIT OR Apache-2.0 |
| [serde](https://crates.io/crates/serde/1.0.230) | 1.0.230 | MIT OR Apache-2.0 |
| [serde-wasm-bindgen](https://crates.io/crates/serde-wasm-bindgen/0.6.5) | 0.6.5 | MIT |
| [serde_core](https://crates.io/crates/serde_core/1.0.230) | 1.0.230 | MIT OR Apache-2.0 |
| [serde_derive](https://crates.io/crates/serde_derive/1.0.230) | 1.0.230 | MIT OR Apache-2.0 |
| [slab](https://crates.io/crates/slab/0.4.12) | 0.4.12 | MIT |
| [syn](https://crates.io/crates/syn/3.0.10) | 3.0.10 | MIT OR Apache-2.0 |
| [unicode-ident](https://crates.io/crates/unicode-ident/1.0.27) | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| [wasm-bindgen](https://crates.io/crates/wasm-bindgen/0.2.130) | 0.2.130 | MIT OR Apache-2.0 |
| [wasm-bindgen-macro](https://crates.io/crates/wasm-bindgen-macro/0.2.130) | 0.2.130 | MIT OR Apache-2.0 |
| [wasm-bindgen-macro-support](https://crates.io/crates/wasm-bindgen-macro-support/0.2.130) | 0.2.130 | MIT OR Apache-2.0 |
| [wasm-bindgen-shared](https://crates.io/crates/wasm-bindgen-shared/0.2.130) | 0.2.130 | MIT OR Apache-2.0 |
| [web-time](https://crates.io/crates/web-time/1.1.0) | 1.1.0 | MIT OR Apache-2.0 |

Additional license texts and notices:

- For crates declaring `MIT OR Apache-2.0` (or the reverse), this project
  uses the Apache-2.0 option; see [LICENSE](LICENSE).
- `cozy-chess` and `cozy-chess-types` are Copyright (c) 2021 analog-hors;
  see [LICENSE-COZY-MIT](LICENSE-COZY-MIT).
- `serde-wasm-bindgen` is Copyright (c) 2019 Cloudflare, Inc.; see
  [LICENSE-SERDE-WASM-BINDGEN-MIT](LICENSE-SERDE-WASM-BINDGEN-MIT).
- `slab` is Copyright (c) 2019 Carl Lerche; see [LICENSE-SLAB-MIT](LICENSE-SLAB-MIT).
- `unicode-ident` includes Unicode, Inc.'s Unicode License V3; see
  [LICENSE-UNICODE-3.0](LICENSE-UNICODE-3.0).

## Test data

The `UHO_4060_v4.epd` opening test data by Stefan Pohl (sp-cc.de), when
distributed with the project, is dedicated to the public domain under CC0 1.0:
https://creativecommons.org/publicdomain/zero/1.0/

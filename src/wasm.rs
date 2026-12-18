use crate::model::Model;
use crate::search::{self, format_move, repetition_key, Limits, SearchResult, SearchState, Table};
use crate::see::{capture, see_ge};
use cozy_chess::{util::parse_uci_move, Board, Move};
use js_sys::Function;
use serde::Deserialize;
use wasm_bindgen::prelude::*;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchOptions {
    depth: Option<u8>,
    movetime_ms: Option<u64>,
    nodes: Option<u64>,
    root_moves: Option<Vec<String>>,
}

#[wasm_bindgen]
pub struct WasmEngine {
    model: Model,
    table: Table,
    state: SearchState,
}

#[wasm_bindgen]
impl WasmEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(hash_mb: usize, model_bytes: Option<Vec<u8>>) -> Result<WasmEngine, JsValue> {
        let model = match model_bytes {
            Some(bytes) => Model::from_bytes(&bytes),
            None => Model::embedded(),
        }
        .map_err(|error| JsValue::from_str(&error))?;
        Ok(Self {
            model,
            table: Table::new(hash_mb),
            state: SearchState::new(),
        })
    }

    #[wasm_bindgen(js_name = setHash)]
    pub fn set_hash(&mut self, hash_mb: usize) {
        self.table = Table::new(hash_mb);
    }

    #[wasm_bindgen(js_name = clearHash)]
    pub fn clear_hash(&mut self) {
        self.table.clear();
        self.state.clear();
    }

    #[wasm_bindgen(js_name = legalMoves)]
    pub fn legal_moves(&self, fen: &str) -> Result<JsValue, JsValue> {
        let board = parse_fen(fen)?;
        let mut moves = Vec::new();
        board.generate_moves(|piece_moves| {
            moves.extend(
                piece_moves
                    .into_iter()
                    .map(|mv| format_move(&board, mv, false)),
            );
            false
        });
        serde_wasm_bindgen::to_value(&moves).map_err(|error| {
            JsValue::from_str(&format!("Could not serialize legal moves: {error}"))
        })
    }

    pub fn search(
        &mut self,
        fen: &str,
        history_moves: Vec<String>,
        options: JsValue,
        on_info: Option<Function>,
    ) -> Result<JsValue, JsValue> {
        let board = parse_fen(fen)?;
        let options = if options.is_null() || options.is_undefined() {
            SearchOptions::default()
        } else {
            serde_wasm_bindgen::from_value(options)
                .map_err(|error| JsValue::from_str(&format!("Invalid search options: {error}")))?
        };

        if options.depth == Some(0) || options.depth.is_some_and(|depth| depth > 126) {
            return Err(JsValue::from_str("depth must be between 1 and 126"));
        }
        if options.movetime_ms == Some(0) || options.nodes == Some(0) {
            return Err(JsValue::from_str(
                "movetimeMs and nodes must be greater than zero",
            ));
        }

        let (replayed_board, replayed_history) = replay_history(&history_moves)?;
        let prior = if replayed_board.hash() == board.hash() {
            replayed_history
        } else {
            Vec::new()
        };

        let root_moves = options
            .root_moves
            .map(|moves| {
                moves
                    .iter()
                    .map(|uci| parse_legal_move(&board, uci))
                    .collect::<Result<Vec<_>, _>>()
            })
            .transpose()?;

        let mut limits = Limits::default();
        limits.depth = options.depth;
        limits.movetime_ms = options.movetime_ms;
        limits.nodes = options.nodes;
        limits.root_moves = root_moves;

        let mut callback_error = None;
        let result = search::think(
            &self.model,
            &mut self.table,
            &mut self.state,
            &board,
            &prior,
            limits,
            |info: SearchResult| {
                if let Some(callback) = &on_info {
                    if callback_error.is_none() {
                        match serde_wasm_bindgen::to_value(&info) {
                            Ok(payload) => {
                                if let Err(error) = callback.call1(&JsValue::NULL, &payload) {
                                    callback_error = Some(error);
                                }
                            }
                            Err(error) => {
                                callback_error = Some(JsValue::from_str(&format!(
                                    "Could not serialize search info: {error}"
                                )));
                            }
                        }
                    }
                }
            },
        );
        if let Some(error) = callback_error {
            return Err(error);
        }
        serde_wasm_bindgen::to_value(&result).map_err(|error| {
            JsValue::from_str(&format!("Could not serialize search result: {error}"))
        })
    }

    #[wasm_bindgen(js_name = evalSacrifice)]
    pub fn eval_sacrifice(&self, fen: &str, move_uci: &str) -> Result<JsValue, JsValue> {
        let board = parse_fen(fen)?;
        let mv = parse_legal_move(&board, move_uci)?;
        let piece_sacrifice =
            board.piece_on(mv.from) != Some(cozy_chess::Piece::Pawn) && !see_ge(&board, mv, -150);

        let mut child = board.clone();
        child.play_unchecked(mv);
        let mut opponent_can_win_material = false;
        child.generate_moves(|moves| {
            for opponent_move in moves {
                if capture(&child, opponent_move).is_some() && see_ge(&child, opponent_move, 200) {
                    opponent_can_win_material = true;
                    return true;
                }
            }
            false
        });

        let result = SacrificeResult {
            is_piece_sacrifice: piece_sacrifice || opponent_can_win_material,
        };
        serde_wasm_bindgen::to_value(&result).map_err(|error| {
            JsValue::from_str(&format!("Could not serialize sacrifice result: {error}"))
        })
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SacrificeResult {
    is_piece_sacrifice: bool,
}

fn parse_fen(fen: &str) -> Result<Board, JsValue> {
    fen.parse::<Board>()
        .map_err(|error| JsValue::from_str(&format!("Invalid FEN: {error}")))
}

fn parse_legal_move(board: &Board, uci: &str) -> Result<Move, JsValue> {
    let mv = parse_uci_move(board, uci)
        .map_err(|error| JsValue::from_str(&format!("Invalid UCI move '{uci}': {error}")))?;
    if !board.is_legal(mv) {
        return Err(JsValue::from_str(&format!("Illegal UCI move: {uci}")));
    }
    Ok(mv)
}

fn replay_history(moves: &[String]) -> Result<(Board, Vec<u64>), JsValue> {
    let mut board = Board::default();
    let mut prior = vec![repetition_key(&board)];
    for uci in moves {
        let mv = parse_legal_move(&board, uci)?;
        board.play_unchecked(mv);
        prior.push(repetition_key(&board));
    }
    Ok((board, prior))
}

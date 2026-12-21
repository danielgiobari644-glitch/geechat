/* GeeChat Games — engine-c4.js
   Connect Four: pure game logic + AI (easy / medium / hard).
   No DOM, no Firebase — fully unit-testable.

   Board: array of 42 cells, columns 0-6, rows 0-5 (row 0 = bottom).
   Cell index = row * 7 + col. Discs: 'R' (red, player 1) / 'Y' (yellow).
   Red always starts. */

const ROWS = 6, COLS = 7;
const idx = (r, c) => r * COLS + c;
const inBoard = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS;

/* all 4-length windows on the board, precomputed */
const WINDOWS = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      const w = [];
      for (let i = 0; i < 4; i++) {
        const rr = r + dr * i, cc = c + dc * i;
        if (!inBoard(rr, cc)) { w.length = 0; break; }
        w.push(idx(rr, cc));
      }
      if (w.length === 4) WINDOWS.push(w);
    }
  }
}

export const ConnectFour = {
  id: 'connect4',
  name: 'Connect 4',

  ROWS, COLS,

  initial() {
    return { board: Array(42).fill(''), turn: 'R', lastMove: -1, heights: Array(COLS).fill(0) };
  },

  legalMoves(state) {
    return state.heights.reduce((acc, h, c) => {
      if (h < ROWS) acc.push(c);
      return acc;
    }, []);
  },

  /* column → landing row (or -1 when full) */
  landingRow(state, col) {
    return state.heights[col] < ROWS ? state.heights[col] : -1;
  },

  apply(state, col) {
    const row = this.landingRow(state, col);
    if (row < 0) throw new Error('That column is full.');
    const next = {
      board: state.board.slice(),
      turn: state.turn === 'R' ? 'Y' : 'R',
      lastMove: idx(row, col),
      heights: state.heights.slice(),
    };
    next.board[idx(row, col)] = state.turn;
    next.heights[col] = row + 1;
    return next;
  },

  winner(state) {
    for (const [a, b, c, d] of WINDOWS) {
      const v = state.board[a];
      if (v && v === state.board[b] && v === state.board[c] && v === state.board[d]) {
        return { winner: v, line: [a, b, c, d] };
      }
    }
    return null;
  },

  status(state) {
    const w = this.winner(state);
    if (w) return { over: true, result: w.winner, line: w.line, reason: 'four-in-a-row' };
    if (this.legalMoves(state).length === 0) return { over: true, result: 'draw', line: [], reason: 'board full' };
    return { over: false, result: null, line: [], reason: '' };
  },

  /* ── AI: negamax + alpha-beta with window heuristics ───────────────── */
  bestMove(state, difficulty = 'hard') {
    const moves = this.legalMoves(state);
    if (!moves.length) return -1;
    /* prefer the centre early on */
    const order = [3, 2, 4, 1, 5, 0, 6].filter(c => moves.includes(c));
    const me = state.turn;

    if (difficulty === 'easy') {
      /* immediate win 40% of the time, else shallow noise */
      const win = order.find(c => this._winsWith(state, c, me));
      if (win !== undefined && Math.random() < 0.5) return win;
      return order[Math.floor(Math.random() * order.length)];
    }
    const depth = difficulty === 'medium' ? 3 : 6;
    let best = -Infinity, bestCol = order[0];
    let alpha = -Infinity, beta = Infinity;
    for (const c of order) {
      const s = this._negamax(this.apply(state, c), depth - 1, -beta, -alpha, me);
      if (s > best || (s === best && Math.abs(3 - c) < Math.abs(3 - bestCol))) {
        best = s; bestCol = c;
      }
      alpha = Math.max(alpha, s);
      if (alpha >= beta) break;
    }
    return bestCol;
  },

  _winsWith(state, col, player) {
    const next = this.apply(state, col);
    return this.winner(next)?.winner === player;
  },

  _negamax(state, depth, alpha, beta, me) {
    const st = this.status(state);
    if (st.over) {
      if (st.result === 'draw') return 0;
      return st.result === me ? 100000 + depth * 100 : -100000 - depth * 100;
    }
    if (depth === 0) return this._evaluate(state, me);
    const maximizing = state.turn === me;
    let best = maximizing ? -Infinity : Infinity;
    for (const c of [3, 2, 4, 1, 5, 0, 6].filter(c => state.heights[c] < ROWS)) {
      const s = this._negamax(this.apply(state, c), depth - 1, alpha, beta, me);
      best = maximizing ? Math.max(best, s) : Math.min(best, s);
      if (maximizing) alpha = Math.max(alpha, s); else beta = Math.min(beta, s);
      if (alpha >= beta) break;
    }
    return best;
  },

  /* window score: 4-in-row ±∞ handled above; count pairs/triples */
  _evaluate(state, me) {
    const opp = me === 'R' ? 'Y' : 'R';
    let score = 0;
    for (const [a, b, c, d] of WINDOWS) {
      let mine = 0, theirs = 0;
      for (const i of [a, b, c, d]) {
        const v = state.board[i];
        if (v === me) mine++; else if (v === opp) theirs++;
      }
      if (mine && theirs) continue;
      if (mine === 3) score += 120;
      else if (mine === 2) score += 24;
      else if (mine === 1) score += 4;
      if (theirs === 3) score -= 140;
      else if (theirs === 2) score -= 26;
      else if (theirs === 1) score -= 5;
    }
    /* centre column preference */
    for (let r = 0; r < ROWS; r++) {
      if (state.board[idx(r, 3)] === me) score += 6;
      if (state.board[idx(r, 3)] === opp) score -= 6;
    }
    return score;
  },
};

export default ConnectFour;

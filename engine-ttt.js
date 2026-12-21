/* GeeChat Games — engine-ttt.js
   Tic Tac Toe: pure game logic + AI (easy / medium / hard).
   No DOM, no Firebase — fully unit-testable.

   Board is an array of 9 cells: '' (empty) | 'X' | 'O'.
   X always starts. */

const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export const TicTacToe = {
  id: 'tictactoe',
  name: 'Tic Tac Toe',

  initial() {
    return { board: Array(9).fill(''), turn: 'X', lastMove: -1 };
  },

  legalMoves(state) {
    return state.board.reduce((acc, cell, i) => {
      if (!cell) acc.push(i);
      return acc;
    }, []);
  },

  /* Returns { winner:'X'|'O'|'', line:[..] } or null when nobody has won. */
  winner(state) {
    for (const [a, b, c] of LINES) {
      const v = state.board[a];
      if (v && v === state.board[b] && v === state.board[c]) {
        return { winner: v, line: [a, b, c] };
      }
    }
    return null;
  },

  status(state) {
    const w = this.winner(state);
    if (w) return { over: true, result: w.winner, line: w.line, reason: 'three-in-a-row' };
    if (this.legalMoves(state).length === 0) return { over: true, result: 'draw', line: [], reason: 'board full' };
    return { over: false, result: null, line: [], reason: '' };
  },

  apply(state, cell) {
    if (state.board[cell]) throw new Error('That square is taken.');
    const next = {
      board: state.board.slice(),
      turn: state.turn === 'X' ? 'O' : 'X',
      lastMove: cell,
    };
    next.board[cell] = state.turn;
    return next;
  },

  /* ── AI ─────────────────────────────────────────────────────────────── */
  /* Hard = perfect minimax. Medium = mostly best, some noise. Easy = greedy/random. */
  bestMove(state, difficulty = 'hard') {
    const moves = this.legalMoves(state);
    if (!moves.length) return -1;
    const me = state.turn;
    if (difficulty === 'easy') {
      /* take an immediate win 30% of the time, otherwise random */
      const win = moves.find(m => this._winsWith(state, m, me));
      return win !== undefined && Math.random() < 0.35 ? win : moves[Math.floor(Math.random() * moves.length)];
    }
    const scored = moves.map(m => ({ m, score: this._minimax(this.apply(state, m), me, 0) }));
    if (difficulty === 'medium') {
      /* 80% best move, 20% second-best (or random if only one) */
      scored.sort((a, b) => b.score - a.score);
      const pick = Math.random() < 0.8 || scored.length === 1 ? 0 : Math.min(1, scored.length - 1);
      return scored[pick].m;
    }
    scored.sort((a, b) => b.score - a.score);
    const top = scored.filter(s => s.score === scored[0].score);
    return top[Math.floor(Math.random() * top.length)].m;
  },

  _winsWith(state, cell, player) {
    const b = state.board.slice();
    b[cell] = player;
    return LINES.some(([a, c, d]) => b[a] && b[a] === b[c] && b[a] === b[d] && b[a] === player);
  },

  /* classic minimax: score from `me`'s perspective */
  _minimax(state, me, depth) {
    const st = this.status(state);
    if (st.over) {
      if (st.result === 'draw') return 0;
      return st.result === me ? 10 - depth : depth - 10;
    }
    const maximizing = state.turn === me;
    let best = maximizing ? -Infinity : Infinity;
    for (const m of this.legalMoves(state)) {
      const s = this._minimax(this.apply(state, m), me, depth + 1);
      best = maximizing ? Math.max(best, s) : Math.min(best, s);
    }
    return best;
  },
};

export default TicTacToe;

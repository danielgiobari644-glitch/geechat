/* GeeChat Games — engine-chess.js
   Chess: complete rules + AI (easy / medium / hard).
   Pure module — no DOM, no Firebase — fully unit-testable.

   Board: array of 64. Piece codes 'P N B R Q K' (white) / lowercase (black),
   '' = empty. Index = rank * 8 + file with rank 0 = the 8th rank:
   a8 = 0 … h8 = 7, a1 = 56 … h1 = 63. White pawns step toward index-8.

   State: { board, turn 'w'|'b', castling {K,Q,k,q}, ep (-1|index), half, full }
   Move:  { from, to, promo ''|'Q'|'R'|'B'|'N', flag ''|'2'|'ep'|'ck'|'cq' } */

const WHITE = 'w', BLACK = 'b';
const FILES = 'abcdefgh';
const squareName = i => `${FILES[i % 8]}${8 - Math.floor(i / 8)}`;
const isWhite = p => !!p && p === p.toUpperCase();
const colorOf = p => !p ? null : (isWhite(p) ? 'w' : 'b');
const same = (p, c) => !!p && colorOf(p) === c;

const KNIGHT_D = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_D = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const RAYS = { R: [[-1, 0], [1, 0], [0, -1], [0, 1]], B: [[-1, -1], [-1, 1], [1, -1], [1, 1]] };
RAYS.Q = [...RAYS.R, ...RAYS.B];

/* piece-square tables (white perspective, index 0 = a8) */
const PST = {
  P: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  N: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  B: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  R: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
  Q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  K: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
};
const VALUE = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };

export const Chess = {
  id: 'chess',
  name: 'Chess',

  squareName,
  colorOf,

  initial() {
    const board = Array(64).fill('');
    const back = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
    for (let f = 0; f < 8; f++) {
      board[f] = back[f].toLowerCase();
      board[8 + f] = 'p';
      board[48 + f] = 'P';
      board[56 + f] = back[f];
    }
    return { board, turn: WHITE, castling: { K: true, Q: true, k: true, q: true }, ep: -1, half: 0, full: 1 };
  },

  fromFen(fen) {
    const [rows, turn, cast = 'KQkq', ep = '-', half = '0', full = '1'] = fen.trim().split(/\s+/);
    const board = Array(64).fill('');
    rows.split('/').forEach((row, r) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) f += +ch;
        else board[r * 8 + f++] = ch;
      }
    });
    return {
      board, turn: turn === 'w' ? WHITE : BLACK,
      castling: { K: cast.includes('K'), Q: cast.includes('Q'), k: cast.includes('k'), q: cast.includes('q') },
      ep: ep === '-' ? -1 : FILES.indexOf(ep[0]) + (8 - +ep[1]) * 8,
      half: +half, full: +full,
    };
  },

  /* ── attack detection ──────────────────────────────────────────────── */
  attacked(state, sq, by) {
    const b = state.board;
    const r0 = Math.floor(sq / 8), f0 = sq % 8;
    /* pawns */
    const pr = by === WHITE ? r0 + 1 : r0 - 1;
    for (const df of [-1, 1]) {
      const f = f0 + df;
      if (f >= 0 && f < 8 && pr >= 0 && pr < 8) {
        const p = b[pr * 8 + f];
        if (same(p, by) && p.toUpperCase() === 'P') return true;
      }
    }
    /* knights */
    for (const [dr, df] of KNIGHT_D) {
      const r = r0 + dr, f = f0 + df;
      if (r >= 0 && r < 8 && f >= 0 && f < 8 && same(b[r * 8 + f], by) && b[r * 8 + f].toUpperCase() === 'N') return true;
    }
    /* king */
    for (const [dr, df] of KING_D) {
      const r = r0 + dr, f = f0 + df;
      if (r >= 0 && r < 8 && f >= 0 && f < 8 && same(b[r * 8 + f], by) && b[r * 8 + f].toUpperCase() === 'K') return true;
    }
    /* sliders */
    for (const kind of ['R', 'B', 'Q']) {
      for (const [dr, df] of RAYS[kind]) {
        let r = r0 + dr, f = f0 + df;
        while (r >= 0 && r < 8 && f >= 0 && f < 8) {
          const p = b[r * 8 + f];
          if (p) {
            if (same(p, by) && p.toUpperCase() === kind) return true;
            break;
          }
          r += dr; f += df;
        }
      }
    }
    return false;
  },

  kingSq(state, color) {
    const k = color === WHITE ? 'K' : 'k';
    return state.board.indexOf(k);
  },

  inCheck(state, color = state.turn) {
    const ks = this.kingSq(state, color);
    return ks >= 0 && this.attacked(state, ks, color === WHITE ? BLACK : WHITE);
  },

  /* ── move generation ───────────────────────────────────────────────── */
  genPseudo(state) {
    const { board: b, turn } = state;
    const moves = [];
    const push = (from, to, promo = '', flag = '') => moves.push({ from, to, promo, flag });

    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (!p || colorOf(p) !== turn) continue;
      const r = Math.floor(sq / 8), f = sq % 8;
      const kind = p.toUpperCase();

      if (kind === 'P') {
        const dir = turn === WHITE ? -1 : 1;
        const startRank = turn === WHITE ? 6 : 1;
        const promoRank = turn === WHITE ? 0 : 7;
        const one = (r + dir) * 8 + f;
        if (r + dir >= 0 && r + dir < 8 && !b[one]) {
          if (r + dir === promoRank) ['Q', 'R', 'B', 'N'].forEach(pr => push(sq, one, pr));
          else push(sq, one);
          const two = (r + 2 * dir) * 8 + f;
          if (r === startRank && !b[two]) push(sq, two, '', '2');
        }
        for (const df of [-1, 1]) {
          const fc = f + df, rc = r + dir;
          if (fc < 0 || fc > 7 || rc < 0 || rc > 7) continue;
          const to = rc * 8 + fc;
          if (b[to] && colorOf(b[to]) !== turn) {
            if (rc === promoRank) ['Q', 'R', 'B', 'N'].forEach(pr => push(sq, to, pr));
            else push(sq, to);
          } else if (to === state.ep) {
            push(sq, to, '', 'ep');
          }
        }
      } else if (kind === 'N' || kind === 'K') {
        for (const [dr, df] of kind === 'N' ? KNIGHT_D : KING_D) {
          const rr = r + dr, ff = f + df;
          if (rr < 0 || rr > 7 || ff < 0 || ff > 7) continue;
          const to = rr * 8 + ff;
          if (!b[to] || colorOf(b[to]) !== turn) push(sq, to);
        }
        if (kind === 'K') {
          const homeRank = turn === WHITE ? 7 : 0;
          if (r === homeRank && f === 4 && !this.inCheck(state, turn)) {
            const kingSide = turn === WHITE ? 'K' : 'k';
            const queenSide = turn === WHITE ? 'Q' : 'q';
            const rookK = homeRank * 8 + 7, rookQ = homeRank * 8;
            if (state.castling[kingSide] && b[rookK].toUpperCase() === 'R' && colorOf(b[rookK]) === turn
              && !b[sq + 1] && !b[sq + 2]
              && !this.attacked(state, sq + 1, turn === WHITE ? BLACK : WHITE)
              && !this.attacked(state, sq + 2, turn === WHITE ? BLACK : WHITE)) {
              push(sq, sq + 2, '', 'ck');
            }
            if (state.castling[queenSide] && b[rookQ].toUpperCase() === 'R' && colorOf(b[rookQ]) === turn
              && !b[sq - 1] && !b[sq - 2] && !b[sq - 3]
              && !this.attacked(state, sq - 1, turn === WHITE ? BLACK : WHITE)
              && !this.attacked(state, sq - 2, turn === WHITE ? BLACK : WHITE)) {
              push(sq, sq - 2, '', 'cq');
            }
          }
        }
      } else {
        for (const [dr, df] of RAYS[kind]) {
          let rr = r + dr, ff = f + df;
          while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) {
            const to = rr * 8 + ff;
            if (!b[to]) push(sq, to);
            else {
              if (colorOf(b[to]) !== turn) push(sq, to);
              break;
            }
            rr += dr; ff += df;
          }
        }
      }
    }
    return moves;
  },

  makeMove(state, mv) {
    const b = state.board.slice();
    const p = b[mv.from];
    if (!p) throw new Error('No piece on the source square.');
    const color = colorOf(p);
    const kind = p.toUpperCase();
    const next = {
      board: b, turn: color === WHITE ? BLACK : WHITE,
      castling: { ...state.castling }, ep: -1,
      half: (kind === 'P' || b[mv.to]) ? 0 : state.half + 1,
      full: color === BLACK ? state.full + 1 : state.full,
    };

    if (mv.flag === 'ep') {
      const capSq = mv.to + (color === WHITE ? 8 : -8);
      b[capSq] = '';
    }
    b[mv.to] = mv.promo ? (color === WHITE ? mv.promo : mv.promo.toLowerCase()) : p;
    b[mv.from] = '';

    if (kind === 'K') {
      if (color === WHITE) { next.castling.K = next.castling.Q = false; }
      else { next.castling.k = next.castling.q = false; }
      if (mv.flag === 'ck') {
        const rank = color === WHITE ? 7 : 0;
        b[rank * 8 + 5] = b[rank * 8 + 7]; b[rank * 8 + 7] = '';
      }
      if (mv.flag === 'cq') {
        const rank = color === WHITE ? 7 : 0;
        b[rank * 8 + 3] = b[rank * 8]; b[rank * 8] = '';
      }
    }
    if (mv.from === 63 || mv.to === 63) next.castling.K = false;
    if (mv.from === 56 || mv.to === 56) next.castling.Q = false;
    if (mv.from === 7 || mv.to === 7) next.castling.k = false;
    if (mv.from === 0 || mv.to === 0) next.castling.q = false;

    if (kind === 'P' && mv.flag === '2') {
      next.ep = (mv.from + mv.to) / 2;
    }
    return next;
  },

  legalMoves(state) {
    const out = [];
    for (const mv of this.genPseudo(state)) {
      const after = this.makeMove(state, mv);
      const mover = state.turn;
      const ks = this.kingSq(after, mover);
      if (ks >= 0 && !this.attacked(after, ks, mover === WHITE ? BLACK : WHITE)) out.push(mv);
    }
    return out;
  },

  movesFrom(state, from) {
    return this.legalMoves(state).filter(m => m.from === from);
  },

  findMove(state, from, to, promo = '') {
    return this.legalMoves(state).find(m => m.from === from && m.to === to && (!promo || m.promo === promo)) || null;
  },

  posKey(state) {
    return state.board.join(',') + state.turn + (state.castling.K ? 'K' : '') + (state.castling.Q ? 'Q' : '')
      + (state.castling.k ? 'k' : '') + (state.castling.q ? 'q' : '') + state.ep;
  },

  insufficient(state) {
    const pieces = state.board.filter(Boolean).map(p => p.toUpperCase());
    if (pieces.some(x => x === 'P' || x === 'R' || x === 'Q')) return false;
    const minors = pieces.filter(x => x === 'N' || x === 'B').length;
    return minors <= 1;
  },

  status(state, positionCounts = null) {
    const moves = this.legalMoves(state);
    const checked = this.inCheck(state);
    if (!moves.length) {
      if (checked) {
        return { over: true, result: state.turn === WHITE ? 'b' : 'w', reason: 'checkmate', moves };
      }
      return { over: true, result: 'draw', reason: 'stalemate', moves };
    }
    if (state.half >= 100) return { over: true, result: 'draw', reason: 'fifty-move rule', moves };
    if (positionCounts && (positionCounts.get(this.posKey(state)) || 0) >= 3) {
      return { over: true, result: 'draw', reason: 'threefold repetition', moves };
    }
    if (this.insufficient(state)) return { over: true, result: 'draw', reason: 'insufficient material', moves };
    return { over: false, result: null, reason: '', moves, check: checked };
  },

  /* ── SAN notation (for move history) ───────────────────────────────── */
  san(state, mv) {
    const p = state.board[mv.from];
    const kind = p.toUpperCase();
    let s = '';
    if (mv.flag === 'ck') s = 'O-O';
    else if (mv.flag === 'cq') s = 'O-O-O';
    else {
      const capture = !!state.board[mv.to] || mv.flag === 'ep';
      if (kind === 'P') {
        s = capture ? `${FILES[mv.from % 8]}x${squareName(mv.to)}` : squareName(mv.to);
        if (mv.promo) s += `=${mv.promo}`;
      } else {
        /* disambiguation */
        const rivals = this.legalMoves(state).filter(m =>
          m.to === mv.to && m.from !== mv.from && state.board[m.from]?.toUpperCase() === kind);
        let dis = '';
        if (rivals.length) {
          const sameFile = rivals.some(m => m.from % 8 === mv.from % 8);
          const sameRank = rivals.some(m => Math.floor(m.from / 8) === Math.floor(mv.from / 8));
          dis = !sameFile ? FILES[mv.from % 8] : !sameRank ? String(8 - Math.floor(mv.from / 8)) : squareName(mv.from);
        }
        s = `${kind}${dis}${capture ? 'x' : ''}${squareName(mv.to)}`;
      }
    }
    const after = this.makeMove(state, mv);
    const st = this.status(after);
    if (st.over && st.reason === 'checkmate') s += '#';
    else if (this.inCheck(after)) s += '+';
    return s;
  },

  /* ── evaluation & AI ───────────────────────────────────────────────── */
  evaluate(state) {
    let score = 0;
    for (let i = 0; i < 64; i++) {
      const p = state.board[i];
      if (!p) continue;
      const white = isWhite(p);
      const kind = p.toUpperCase();
      const pst = PST[kind];
      const v = VALUE[kind] + pst[white ? i : 63 - i];
      score += white ? v : -v;
    }
    return score; /* + = white ahead */
  },

  bestMove(state, difficulty = 'medium') {
    const moves = this.legalMoves(state);
    if (!moves.length) return null;
    const me = state.turn;
    const sign = me === WHITE ? 1 : -1;
    const depth = difficulty === 'easy' ? 1 : difficulty === 'medium' ? 2 : 3;

    /* order: captures & promotions first (better pruning) */
    const ordered = moves.slice().sort((a, b) =>
      ((state.board[b.to] ? 1 : 0) + (b.promo ? 1 : 0)) - ((state.board[a.to] ? 1 : 0) + (a.promo ? 1 : 0)));

    let alpha = -Infinity, bestScore = -Infinity, best = ordered[0];
    for (const mv of ordered) {
      const after = this.makeMove(state, mv);
      let s = -this._negamax(after, depth - 1, -Infinity, -alpha, me, sign);
      if (difficulty === 'easy') s += Math.random() * 55 - 25;
      if (difficulty === 'medium') s += Math.random() * 12;
      if (s > bestScore) { bestScore = s; best = mv; }
      alpha = Math.max(alpha, s);
    }
    return best;
  },

  _negamax(state, depth, alpha, beta, me, sign) {
    const st = this.status(state);
    if (st.over) {
      if (st.result === 'draw') return 0;
      return st.result === me ? 100000 + depth : -100000 - depth;
    }
    if (depth === 0) return sign * this.evaluate(state);
    const moves = this.legalMoves(state);
    const ordered = moves.sort((a, b) =>
      ((state.board[b.to] ? 1 : 0) + (b.promo ? 1 : 0)) - ((state.board[a.to] ? 1 : 0) + (a.promo ? 1 : 0)));
    let best = -Infinity;
    for (const mv of ordered) {
      const after = this.makeMove(state, mv);
      best = Math.max(best, -this._negamax(after, depth - 1, -beta, -alpha, me, sign));
      alpha = Math.max(alpha, best);
      if (alpha >= beta) break;
    }
    return best;
  },
};

export default Chess;

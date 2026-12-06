// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206 bounty.
//
// Kociemba two-phase algorithm, implemented from scratch: every move table is
// derived at startup from cube geometry (cubie coordinates + sticker normals),
// so the repository ships no lookup tables. Phase 1 drives twist/flip/slice
// coordinates into the subgroup G1 = <U,D,R2,L2,F2,B2>; phase 2 solves inside
// G1. For short solutions the search enumerates phase-1 solutions of
// increasing length and solves phase 2 for each, keeping the best total, and
// repeats the search on the inverse cube and on the two other subgroup axes
// (whole-cube rotations). Work is budgeted by search nodes, never by the
// clock, so two runs on the same set are byte-identical.
//
// Input:  /input/i001..i010/cube.txt  (54-letter facelet string, U R F D L B)
// Output: /output/<id>/solution.txt   (space-separated HTM moves)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- geometry
// Faces 0..5 = U R F D L B. Axes: x right, y up, z front.
const FACE_N = [[0,1,0],[1,0,0],[0,0,1],[0,-1,0],[-1,0,0],[0,0,-1]];
const FACE_U = [[0,0,-1],[0,1,0],[0,1,0],[0,0,1],[0,1,0],[0,1,0]]; // toward top row
const FACE_R = [[1,0,0],[0,0,-1],[1,0,0],[1,0,0],[0,0,1],[-1,0,0]]; // toward right col
const FACE_LETTER = 'URFDLB';

// facelet index -> {coord, normal}
const FACELETS = [];
for (let f = 0; f < 6; f++) {
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const c = [0, 0, 0];
    for (let a = 0; a < 3; a++) c[a] = FACE_N[f][a] + FACE_U[f][a] * (1 - row) + FACE_R[f][a] * (col - 1);
    FACELETS.push({ coord: c, normal: FACE_N[f], face: f });
  }
}
const faceletIndex = new Map(FACELETS.map((s, i) => [s.coord.join(',') + '|' + s.normal.join(','), i]));

// Cubie positions, Kociemba order.
const CORNER_COORD = [[1,1,1],[-1,1,1],[-1,1,-1],[1,1,-1],[1,-1,1],[-1,-1,1],[-1,-1,-1],[1,-1,-1]];
const EDGE_COORD = [[1,1,0],[0,1,1],[-1,1,0],[0,1,-1],[1,-1,0],[0,-1,1],[-1,-1,0],[0,-1,-1],[1,0,1],[-1,0,1],[-1,0,-1],[1,0,-1]];
const key = (v) => v.join(',');
const cornerAt = new Map(CORNER_COORD.map((c, i) => [key(c), i]));
const edgeAt = new Map(EDGE_COORD.map((c, i) => [key(c), i]));

// Face normals of a cubie position, primary (U/D for corners and UD edges,
// F/B for slice edges) first.
function posNormals(coord, isCorner) {
  const ns = [];
  for (let a = 0; a < 3; a++) if (coord[a] !== 0) {
    const n = [0, 0, 0]; n[a] = coord[a]; ns.push(n);
  }
  const primaryAxis = isCorner || coord[1] !== 0 ? 1 : 2;
  ns.sort((p, q) => (Math.abs(q[primaryAxis]) - Math.abs(p[primaryAxis])));
  return ns;
}
// Corner orientation label: 0 = primary sticker on U/D face, then clockwise
// viewed from outside the corner. (y,x,z) is clockwise iff det<0, i.e. xyz>0.
function cornerLabel(coord, normal) {
  if (normal[1] !== 0) return 0;
  const cwSecondAxis = coord[0] * coord[1] * coord[2] > 0 ? 0 : 2; // x if xyz>0 else z
  return normal[cwSecondAxis] !== 0 ? 1 : 2;
}
function edgeLabel(coord, normal) {
  const primaryAxis = coord[1] !== 0 ? 1 : 2;
  return normal[primaryAxis] !== 0 ? 0 : 1;
}

// Rotation of integer vector v by a face turn: face f, power p (1 CW, 2, 3 CCW
// viewed from outside). CW from outside = -90 deg about outward normal n:
// v' = n(n.v) - (n x v). Applied p times.
function rotFace(v, f, p) {
  const n = FACE_N[f];
  let r = v;
  for (let i = 0; i < p; i++) {
    const d = n[0] * r[0] + n[1] * r[1] + n[2] * r[2];
    const cx = n[1] * r[2] - n[2] * r[1], cy = n[2] * r[0] - n[0] * r[2], cz = n[0] * r[1] - n[1] * r[0];
    r = [n[0] * d - cx, n[1] * d - cy, n[2] * d - cz];
  }
  return r;
}
const inLayer = (coord, f) => coord[0] * FACE_N[f][0] + coord[1] * FACE_N[f][1] + coord[2] * FACE_N[f][2] === 1;

// ------------------------------------------------------------- cubie moves
// Move m = face*3 + (power-1), 18 moves. For each: cpFrom[pos'] = pos (cubie
// arriving at pos' came from pos), coDelta[pos'] added to its orientation.
const MOVES = [];
for (let f = 0; f < 6; f++) for (let p = 1; p <= 3; p++) {
  const cpFrom = new Int8Array(8), coDelta = new Int8Array(8);
  const epFrom = new Int8Array(12), eoDelta = new Int8Array(12);
  for (let pos = 0; pos < 8; pos++) {
    const c = CORNER_COORD[pos];
    if (!inLayer(c, f)) { cpFrom[pos] = pos; continue; }
    const c2 = rotFace(c, f, p), pos2 = cornerAt.get(key(c2));
    cpFrom[pos2] = pos;
    const primary = [0, c[1], 0]; // primary sticker normal when co = 0
    coDelta[pos2] = cornerLabel(c2, rotFace(primary, f, p));
  }
  for (let pos = 0; pos < 12; pos++) {
    const c = EDGE_COORD[pos];
    if (!inLayer(c, f)) { epFrom[pos] = pos; continue; }
    const c2 = rotFace(c, f, p), pos2 = edgeAt.get(key(c2));
    epFrom[pos2] = pos;
    const pa = c[1] !== 0 ? 1 : 2;
    const primary = [0, 0, 0]; primary[pa] = c[pa];
    eoDelta[pos2] = edgeLabel(c2, rotFace(primary, f, p));
  }
  MOVES.push({ face: f, power: p, cpFrom, coDelta, epFrom, eoDelta });
}
function applyMove(state, m) {
  const mv = MOVES[m], cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) { const s = mv.cpFrom[i]; cp[i] = state.cp[s]; co[i] = (state.co[s] + mv.coDelta[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = mv.epFrom[i]; ep[i] = state.ep[s]; eo[i] = state.eo[s] ^ mv.eoDelta[i]; }
  return { cp, co, ep, eo };
}
const solvedState = () => ({
  cp: Int8Array.from([0,1,2,3,4,5,6,7]), co: new Int8Array(8),
  ep: Int8Array.from([0,1,2,3,4,5,6,7,8,9,10,11]), eo: new Int8Array(12),
});

// Parse a 54-letter facelet string into a cubie state.
function parseCube(str) {
  const s = str.trim();
  const colorAt = (coord, normal) => s[faceletIndex.get(key(coord) + '|' + key(normal))];
  const homeOf = (colors, coords) => coords.findIndex((c) => {
    const home = posNormals(c, coords === CORNER_COORD).map((n) => FACE_LETTER[FACE_N.findIndex((fn) => key(fn) === key(n))]);
    return home.slice().sort().join('') === colors.slice().sort().join('');
  });
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  for (let pos = 0; pos < 8; pos++) {
    const c = CORNER_COORD[pos], ns = posNormals(c, true);
    const colors = ns.map((n) => colorAt(c, n));
    cp[pos] = homeOf(colors, CORNER_COORD);
    const pi = colors.findIndex((col) => col === 'U' || col === 'D');
    co[pos] = cornerLabel(c, ns[pi]);
  }
  for (let pos = 0; pos < 12; pos++) {
    const c = EDGE_COORD[pos], ns = posNormals(c, false);
    const colors = ns.map((n) => colorAt(c, n));
    ep[pos] = homeOf(colors, EDGE_COORD);
    const primaryColors = ep[pos] < 8 ? 'UD' : 'FB'; // primary sticker of the cubie
    const pi = colors.findIndex((col) => primaryColors.includes(col));
    eo[pos] = edgeLabel(c, ns[pi]);
  }
  return { cp, co, ep, eo };
}
function invertState(st) {
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) { cp[st.cp[i]] = i; co[st.cp[i]] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[st.ep[i]] = i; eo[st.ep[i]] = st.eo[i]; }
  return { cp, co, ep, eo };
}

// -------------------------------------------------------------- coordinates
const Cnk = [[1],[1,1],[1,2,1],[1,3,3,1],[1,4,6,4,1],[1,5,10,10,5,1],[1,6,15,20,15,6,1],
  [1,7,21,35,35,21,7,1],[1,8,28,56,70,56,28,8,1],[1,9,36,84,126,126,84,36,9,1],
  [1,10,45,120,210,252,210,120,45,10,1],[1,11,55,165,330,462,462,330,165,55,11,1],
  [1,12,66,220,495,792,924,792,495,220,66,12,1]];
const binom = (n, k) => (k < 0 || k > n ? 0 : Cnk[n][k]);

const twistOf = (co) => { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let t = 0; for (let i = 10; i >= 0; i--) t = t * 2 + eo[i]; return t; };
function sliceOf(ep) { // rank of the 4 positions holding slice edges (8..11)
  let rank = 0, k = 0;
  for (let pos = 0; pos < 12; pos++) if (ep[pos] >= 8) { k++; rank += binom(pos, k); }
  return rank;
}
const SLICE_SOLVED = sliceOf(solvedState().ep);
function permRank(p, n) {
  let rank = 0;
  for (let i = 0; i < n; i++) { let smaller = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++; rank = rank * (n - i) + smaller; }
  return rank;
}
function permUnrank(rank, n) {
  const p = new Int8Array(n), used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let f = 1; for (let j = 2; j <= n - 1 - i; j++) f *= j;
    let idx = Math.floor(rank / f); rank %= f;
    for (let v = 0; v < n; v++) if (!used[v]) { if (idx === 0) { p[i] = v; used[v] = true; break; } idx--; }
  }
  return p;
}

// ------------------------------------------------------------ move tables
function buildTables() {
  const twistMove = new Uint16Array(2187 * 18), flipMove = new Uint16Array(2048 * 18), sliceMove = new Uint16Array(495 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Int8Array(8); let x = t, sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    const st = { cp: solvedState().cp, co, ep: solvedState().ep, eo: new Int8Array(12) };
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(applyMove(st, m).co);
  }
  for (let t = 0; t < 2048; t++) {
    const eo = new Int8Array(12); let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (t >> i) & 1; sum += eo[i]; }
    eo[11] = sum % 2;
    const st = { cp: solvedState().cp, co: new Int8Array(8), ep: solvedState().ep, eo };
    for (let m = 0; m < 18; m++) flipMove[t * 18 + m] = flipOf(applyMove(st, m).eo);
  }
  for (let t = 0; t < 495; t++) {
    // unrank 4-subset (colex): positions p1<p2<p3<p4, rank = C(p1,1)+C(p2,2)+C(p3,3)+C(p4,4)
    const pos = []; let r = t;
    for (let k = 4; k >= 1; k--) { let p = k - 1; while (binom(p + 1, k) <= r) p++; pos.unshift(p); r -= binom(p, k); }
    const ep = new Int8Array(12); let a = 0, b = 8;
    for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? b++ : a++;
    const st = { cp: solvedState().cp, co: new Int8Array(8), ep, eo: new Int8Array(12) };
    for (let m = 0; m < 18; m++) sliceMove[t * 18 + m] = sliceOf(applyMove(st, m).ep);
  }
  // Phase-2 moves: U U2 U' D D2 D' R2 F2 L2 B2
  const P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
  const cpMove = new Uint16Array(40320 * 10), epMove = new Uint16Array(40320 * 10), spMove = new Uint16Array(24 * 10);
  for (let t = 0; t < 40320; t++) {
    const cp = permUnrank(t, 8);
    const stC = { cp, co: new Int8Array(8), ep: solvedState().ep, eo: new Int8Array(12) };
    const ep = new Int8Array(12); ep.set(permUnrank(t, 8)); ep.set([8, 9, 10, 11], 8);
    const stE = { cp: solvedState().cp, co: new Int8Array(8), ep, eo: new Int8Array(12) };
    for (let i = 0; i < 10; i++) {
      cpMove[t * 10 + i] = permRank(applyMove(stC, P2[i]).cp, 8);
      epMove[t * 10 + i] = permRank(applyMove(stE, P2[i]).ep.subarray(0, 8), 8);
    }
  }
  for (let t = 0; t < 24; t++) {
    const ep = new Int8Array(12); ep.set([0,1,2,3,4,5,6,7]);
    const sp = permUnrank(t, 4); for (let i = 0; i < 4; i++) ep[8 + i] = sp[i] + 8;
    const st = { cp: solvedState().cp, co: new Int8Array(8), ep, eo: new Int8Array(12) };
    for (let i = 0; i < 10; i++) {
      const e2 = applyMove(st, P2[i]).ep, q = new Int8Array(4);
      for (let j = 0; j < 4; j++) q[j] = e2[8 + j] - 8;
      spMove[t * 10 + i] = permRank(q, 4);
    }
  }
  // Pruning tables by BFS.
  function bfs(sizeA, sizeB, moveA, moveB, movesPer, startA, startB) {
    const dist = new Int8Array(sizeA * sizeB).fill(-1);
    const queue = new Int32Array(sizeA * sizeB);
    let head = 0, tail = 0;
    dist[startA * sizeB + startB] = 0; queue[tail++] = startA * sizeB + startB;
    while (head < tail) {
      const cur = queue[head++], a = (cur / sizeB) | 0, b = cur % sizeB, d = dist[cur] + 1;
      for (let i = 0; i < movesPer; i++) {
        const na = moveA[a * movesPer + i], nb = moveB[b * movesPer + i], idx = na * sizeB + nb;
        if (dist[idx] < 0) { dist[idx] = d; queue[tail++] = idx; }
      }
    }
    return dist;
  }
  const twistSlice = bfs(2187, 495, twistMove, sliceMove, 18, 0, SLICE_SOLVED);
  const twistFlip = bfs(2187, 2048, twistMove, flipMove, 18, 0, 0);
  const flipSlice = bfs(2048, 495, flipMove, sliceMove, 18, 0, SLICE_SOLVED);
  const cpSlice = bfs(40320, 24, cpMove, spMove, 10, 0, 0);
  const epSlice = bfs(40320, 24, epMove, spMove, 10, 0, 0);
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove, twistSlice, flipSlice, twistFlip, cpSlice, epSlice, P2 };
}
let T = null;
const tables = () => (T ??= buildTables());

// ------------------------------------------------------------------ search
const axisOf = (face) => face % 3;
function moveAllowed(face, prevFace) {
  if (prevFace < 0) return true;
  if (face === prevFace) return false;
  if (axisOf(face) === axisOf(prevFace) && face < prevFace) return false; // commuting pair, one order only
  return true;
}

// Phase 2: DFS for any solution of length <= bound (not necessarily optimal:
// proving phase-2 optimality is where naive two-phase search burns its
// budget). Moves are tried in order of increasing child lower bound, and each
// attempt is node-capped so one hard phase-1 entry cannot eat the budget.
const ordM2 = new Int8Array(10 * 32), ordLb2 = new Int8Array(10 * 32);
function solvePhase2(cp, ep, sp, bound, budget, cap) {
  const { cpMove, epMove, spMove, cpSlice, epSlice, P2 } = tables();
  const path = [];
  let left = cap;
  function dfs(cp, ep, sp, depth, prevFace) {
    if (--budget.nodes < 0 || --left < 0) return false;
    if (cp === 0 && ep === 0 && sp === 0) return true;
    if (depth === 0) return false;
    const lb = Math.max(cpSlice[cp * 24 + sp], epSlice[ep * 24 + sp]);
    if (lb > depth) return false;
    const base = path.length * 10;
    let cnt = 0;
    for (let i = 0; i < 10; i++) {
      const face = (P2[i] / 3) | 0;
      if (!moveAllowed(face, prevFace)) continue;
      const ncp = cpMove[cp * 10 + i], nsp = spMove[sp * 10 + i];
      const clb = Math.max(cpSlice[ncp * 24 + nsp], epSlice[epMove[ep * 10 + i] * 24 + nsp]);
      if (clb > depth - 1) continue;
      let j = cnt++;
      while (j > 0 && ordLb2[base + j - 1] > clb) { ordLb2[base + j] = ordLb2[base + j - 1]; ordM2[base + j] = ordM2[base + j - 1]; j--; }
      ordLb2[base + j] = clb; ordM2[base + j] = i;
    }
    for (let k = 0; k < cnt; k++) {
      const i = ordM2[base + k], m = P2[i];
      path.push(m);
      if (dfs(cpMove[cp * 10 + i], epMove[ep * 10 + i], spMove[sp * 10 + i], depth - 1, (m / 3) | 0)) return true;
      path.pop();
      if (budget.nodes < 0 || left < 0) return false;
    }
    return false;
  }
  const lb2 = Math.max(cpSlice[cp * 24 + sp], epSlice[ep * 24 + sp]);
  for (let b = lb2; b <= bound; b++) {
    path.length = 0;
    if (dfs(cp, ep, sp, b, -1)) return path.slice();
    if (budget.nodes < 0 || left < 0) return null;
  }
  return null;
}

// One two-phase search on a cubie state. Returns best move list found within
// the node budget (always a complete solution: the first one found is kept).
const ordM1 = new Int8Array(18 * 32), ordLb1 = new Int8Array(18 * 32);
function searchState(state, budget) {
  const { twistMove, flipMove, sliceMove, twistSlice, flipSlice, twistFlip, cpSlice, epSlice } = tables();
  const twist0 = twistOf(state.co), flip0 = flipOf(state.eo), slice0 = sliceOf(state.ep);
  const lb1 = Math.max(twistSlice[twist0 * 495 + slice0], flipSlice[flip0 * 495 + slice0], twistFlip[twist0 * 2048 + flip0]);
  let best = null;
  const path = [];
  const scp = new Int8Array(8), sco = new Int8Array(8), sep = new Int8Array(12), seo = new Int8Array(12);
  const tcp = new Int8Array(8), tco = new Int8Array(8), tep = new Int8Array(12), teo = new Int8Array(12);
  function phase1Done() {
    scp.set(state.cp); sco.set(state.co); sep.set(state.ep); seo.set(state.eo);
    for (const m of path) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) { const s = mv.cpFrom[i]; tcp[i] = scp[s]; tco[i] = (sco[s] + mv.coDelta[i]) % 3; }
      for (let i = 0; i < 12; i++) { const s = mv.epFrom[i]; tep[i] = sep[s]; teo[i] = seo[s] ^ mv.eoDelta[i]; }
      scp.set(tcp); sco.set(tco); sep.set(tep); seo.set(teo);
    }
    const cp = permRank(scp, 8), ep = permRank(sep.subarray(0, 8), 8);
    const sp = permRank(Int8Array.from(sep.subarray(8), (v) => v - 8), 4);
    const lb2 = Math.max(cpSlice[cp * 24 + sp], epSlice[ep * 24 + sp]);
    if (best && path.length + lb2 >= best.length) return;
    const bound = best ? best.length - 1 - path.length : 24;
    // First solution: uncapped (must answer). Later attempts capped, cap
    // growing as the target tightens.
    const cap = best ? 15000 : Infinity;
    const sol2 = solvePhase2(cp, ep, sp, bound, budget, cap);
    if (sol2) {
      const total = path.concat(sol2);
      if (!best || total.length < best.length) best = total;
    }
  }
  let levelLeft = Infinity;
  function dfs(twist, flip, slice, depth, prevFace) {
    if (--budget.nodes < 0 || --levelLeft < 0) return;
    if (depth === 0) {
      if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) phase1Done();
      return;
    }
    if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) return; // shorter d1 already enumerated
    const lb = Math.max(twistSlice[twist * 495 + slice], flipSlice[flip * 495 + slice], twistFlip[twist * 2048 + flip]);
    if (lb > depth) return;
    if (best && path.length + lb >= best.length) return;
    const base = path.length * 18;
    let cnt = 0;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!moveAllowed(face, prevFace)) continue;
      const ns = sliceMove[slice * 18 + m];
      const nt2 = twistMove[twist * 18 + m], nf2 = flipMove[flip * 18 + m];
      const clb = Math.max(twistSlice[nt2 * 495 + ns], flipSlice[nf2 * 495 + ns], twistFlip[nt2 * 2048 + nf2]);
      if (clb > depth - 1) continue;
      let j = cnt++;
      while (j > 0 && ordLb1[base + j - 1] > clb) { ordLb1[base + j] = ordLb1[base + j - 1]; ordM1[base + j] = ordM1[base + j - 1]; j--; }
      ordLb1[base + j] = clb; ordM1[base + j] = m;
    }
    for (let k = 0; k < cnt; k++) {
      const m = ordM1[base + k];
      path.push(m);
      dfs(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth - 1, (m / 3) | 0);
      path.pop();
      if (budget.nodes < 0 || levelLeft < 0) return;
      if (best && best.length <= 14) return;
    }
  }
  for (let d1 = lb1; d1 <= Math.min(lb1 + 8, 12); d1++) {
    levelLeft = Math.max(400000, (budget.nodes * 0.5) | 0);
    if (best && d1 >= best.length) break;
    dfs(twist0, flip0, slice0, d1, -1);
    if (budget.nodes < 0) break;
    if (best && best.length <= 14) break;
  }
  return best;
}

// Whole-cube rotations sending the UD axis to RL / FB, as facelet perms and
// face maps, so the same search covers the other two subgroups.
const ROTATIONS = [
  null, // identity (UD axis)
  (v) => [v[1], -v[0], v[2]],  // y axis -> x axis
  (v) => [v[0], -v[2], v[1]],  // y axis -> z axis
].map((rot) => {
  if (!rot) return null;
  const perm = new Int8Array(54); // transformed[i] = original[perm[i]]
  for (let i = 0; i < 54; i++) {
    const s = FACELETS[i];
    perm[faceletIndex.get(key(rot(s.coord)) + '|' + key(rot(s.normal)))] = i;
  }
  const faceBack = []; // face in transformed cube -> face in original cube
  for (let f = 0; f < 6; f++) {
    const n = rot(FACE_N[f]);
    faceBack[FACE_N.findIndex((fn) => key(fn) === key(n))] = f;
  }
  return { perm, faceBack };
});

const moveName = (m) => FACE_LETTER[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invMove = (m) => ((m / 3) | 0) * 3 + (2 - (m % 3)); // power 1<->3, 2->2

// Solve one facelet string. nodeBudget is split over axis/inverse variants;
// unused budget rolls over, and the search stops early at <= 15 moves.
export function solveCube(facelets, nodeBudget) {
  let best = null;
  let remaining = nodeBudget;
  const variants = [];
  for (let axis = 0; axis < 3; axis++) for (const inv of [false, true]) variants.push([axis, inv]);
  for (let vi = 0; vi < variants.length; vi++) {
    if (best && best.length <= 15) break;
    const [axis, inv] = variants[vi];
    const weights = [3, 3, 1, 1, 1, 1];
    const wsum = weights.slice(vi).reduce((a, b) => a + b, 0);
    const share = Math.ceil(remaining * weights[vi] / wsum);
    const budget = { nodes: share };
    let str = facelets.trim();
    const R = ROTATIONS[axis];
    if (R) str = Array.from(R.perm, (i) => str[i]).join('');
    let state = parseCube(str);
    if (inv) state = invertState(state);
    const sol = searchState(state, budget);
    remaining -= share - Math.max(budget.nodes, 0);
    if (!sol) continue;
    let moves = inv ? sol.slice().reverse().map(invMove) : sol;
    if (R) moves = moves.map((m) => R.faceBack[(m / 3) | 0] * 3 + (m % 3));
    if (!best || moves.length < best.length) best = moves;
  }
  return best.map(moveName).join(' ');
}

// Replay helper (used by local validation): apply named moves to a facelet
// string geometrically and return the resulting string.
export function applyNamedMoves(facelets, names) {
  let cur = facelets.trim().split('');
  for (const name of names) {
    if (!name) continue;
    const f = FACE_LETTER.indexOf(name[0]);
    const p = name[1] === '2' ? 2 : name[1] === "'" ? 3 : 1;
    const next = cur.slice();
    for (let i = 0; i < 54; i++) {
      const s = FACELETS[i];
      if (!inLayer(s.coord, f)) continue;
      const j = faceletIndex.get(key(rotFace(s.coord, f, p)) + '|' + key(rotFace(s.normal, f, p)));
      next[j] = cur[i];
    }
    cur = next;
  }
  return cur.join('');
}
export const SOLVED = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// -------------------------------------------------------------------- main
const NODE_BUDGET_PER_CUBE = 4600000;
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  tables(); // build once, before solving
  for (const id of readdirSync(I).sort()) {
    const cube = readFileSync(join(I, id, 'cube.txt'), 'utf8');
    const solution = solveCube(cube, NODE_BUDGET_PER_CUBE);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), solution + '\n');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

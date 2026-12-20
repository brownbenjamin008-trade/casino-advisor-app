// Pure game math for the Casino advisor page. No DOM. Loaded by index.html and by test.mjs.
(function (root) {
  'use strict';

  // ================= BACCARAT =================
  // Ranks 1..13 (A..K); baccarat value A=1, 2-9 face, T/J/Q/K = 0.
  const bval = r => (r >= 10 ? 0 : r);
  const bacShoe = decks => { const s = new Array(14).fill(0); for (let r = 1; r <= 13; r++) s[r] = 4 * decks; return s; };

  function bankerDraws(bt, p3) {
    if (bt <= 2) return true;
    if (bt === 3) return p3 !== 8;
    if (bt === 4) return p3 >= 2 && p3 <= 7;
    if (bt === 5) return p3 >= 4 && p3 <= 7;
    if (bt === 6) return p3 === 6 || p3 === 7;
    return false;
  }

  // Exact probabilities of one coup from a 13-rank shoe.
  function bacOutcomes(s) {
    const v = new Array(10).fill(0);
    for (let r = 1; r <= 13; r++) v[bval(r)] += s[r];
    let N = v.reduce((a, b) => a + b, 0);
    if (N < 6) return null;
    const o = { player: 0, banker: 0, tie: 0, dragon: 0, panda: 0 };
    const rec = (pt, bt, p3c, b3c, p) => {
      if (pt > bt) { o.player += p; if (p3c && pt === 8) o.panda += p; }
      else if (bt > pt) { o.banker += p; if (b3c && bt === 7) o.dragon += p; }
      else o.tie += p;
    };
    const take = c => { const w = v[c] / N; v[c]--; N--; return w; };
    const back = c => { v[c]++; N++; };
    for (let p1 = 0; p1 < 10; p1++) { if (!v[p1]) continue; const w1 = take(p1);
      for (let b1 = 0; b1 < 10; b1++) { if (!v[b1]) continue; const w2 = w1 * take(b1);
        for (let p2 = 0; p2 < 10; p2++) { if (!v[p2]) continue; const w3 = w2 * take(p2);
          for (let b2 = 0; b2 < 10; b2++) { if (!v[b2]) continue; const w4 = w3 * take(b2);
            const pt = (p1 + p2) % 10, bt = (b1 + b2) % 10;
            if (pt >= 8 || bt >= 8) rec(pt, bt, false, false, w4);
            else if (pt <= 5) {
              for (let p3 = 0; p3 < 10; p3++) { if (!v[p3]) continue; const w5 = w4 * take(p3);
                const pt3 = (pt + p3) % 10;
                if (bankerDraws(bt, p3)) { for (let b3 = 0; b3 < 10; b3++) { if (v[b3]) rec(pt3, (bt + b3) % 10, true, true, w5 * v[b3] / N); } }
                else rec(pt3, bt, true, false, w5);
                back(p3); }
            } else if (bt <= 5) {
              for (let b3 = 0; b3 < 10; b3++) { if (v[b3]) rec(pt, (bt + b3) % 10, false, true, w4 * v[b3] / N); }
            } else rec(pt, bt, false, false, w4);
            back(b2); }
          back(p2); }
        back(b1); }
      back(p1); }
    const n = s.slice(1).reduce((a, b) => a + b, 0);
    let pair = 0; for (let r = 1; r <= 13; r++) pair += s[r] * (s[r] - 1);
    o.pair = pair / (n * (n - 1));
    return o;
  }

  // All bets ranked by EV. rules: { ez:boolean, tie:8|9 }
  function bacBets(o, rules) {
    const out = [
      { key: 'banker', name: 'Banker', p: o.banker, pays: rules.ez ? 1 : 0.95,
        ev: rules.ez ? (o.banker - o.dragon) - o.player : 0.95 * o.banker - o.player },
      { key: 'player', name: 'Player', p: o.player, pays: 1, ev: o.player - o.banker },
      { key: 'tie', name: `Tie ${rules.tie}:1`, p: o.tie, pays: rules.tie, ev: rules.tie * o.tie - (1 - o.tie) },
      { key: 'pair', name: 'Either pair 11:1', p: o.pair, pays: 11, ev: 11 * o.pair - (1 - o.pair) },
    ];
    if (rules.ez) {
      out.push({ key: 'dragon', name: 'Dragon 7 40:1', p: o.dragon, pays: 40, ev: 40 * o.dragon - (1 - o.dragon) });
      out.push({ key: 'panda', name: 'Panda 8 25:1', p: o.panda, pays: 25, ev: 25 * o.panda - (1 - o.panda) });
    }
    return out.sort((a, b) => b.ev - a.ev);
  }

  const FRESH8 = bacOutcomes(bacShoe(8));

  // Money won/lost on one hand. side: 'B'|'P'|'T'|null ; result: 'B'|'P'|'T' ; b3seven: banker won with 3-card 7 (EZ push)
  function settle(side, amt, result, rules, b3seven) {
    if (!side || !amt) return 0;
    if (side === 'T') return result === 'T' ? amt * rules.tie : -amt;
    if (result === 'T') return 0;
    if (side === 'B') {
      if (result !== 'B') return -amt;
      if (rules.ez) return b3seven ? 0 : amt;
      return amt * 0.95;
    }
    return result === 'P' ? amt : -amt;
  }

  // The floor you must not go below: the stop-loss, or a lock that rises with your peak.
  function floorOf(s) {
    const peak = s.peak || 0;
    let lock = -Infinity;
    if (s.lockPct > 0 && peak >= 2 * s.base) lock = Math.floor(peak * s.lockPct / 100 / s.step) * s.step;
    return Math.max(s.stop, lock);
  }

  // Next-bet recommendation for the plan. s: {pnl, peak, base, min, max, step, target, stop, lockPct, mode, rules}
  // mode 'grind' = flat base bet; mode 'target' = bold play: bet just enough to reach the target in one win.
  function recommend(s) {
    const floor = floorOf(s);
    const pays = s.rules.ez ? 1 : 0.95;
    if (s.target != null && s.pnl >= s.target) return { action: 'cashout', amt: 0, floor, why: `Target hit. Cash out at ${money(s.pnl)}.` };
    const room = s.pnl - floor; // how much you can lose before the floor
    if (room < s.min) return { action: 'stop', amt: 0, floor,
      why: floor > s.stop ? `Profit lock reached: walk with ${money(s.pnl)}.` : `Stop-loss reached: done at ${money(s.pnl)}.` };
    let amt;
    if (s.mode === 'target' && s.target != null) {
      const need = s.target - s.pnl;
      amt = Math.ceil(need / pays / s.step) * s.step;
    } else amt = s.base;
    amt = Math.min(amt, s.max, Math.floor(room / s.step) * s.step);
    amt = Math.max(amt, s.min);
    const why = s.mode === 'target'
      ? (amt * pays >= s.target - s.pnl ? 'One win reaches your target.' : `Max-size bet toward the target (need ${money(s.target - s.pnl)}).`)
      : 'Flat base bet. Lowest house edge on the table.';
    return { action: 'bet', side: 'B', amt, floor, why };
  }

  // Monte Carlo of the plan from here: chance to hit target before the floor.
  function simulate(s, sims = 6000, maxHands = 400, rng = Math.random) {
    const o = FRESH8, pB = o.banker, pP = o.player, pDr = o.dragon;
    let hit = 0, stop = 0, open = 0, sumEnd = 0;
    for (let i = 0; i < sims; i++) {
      const st = { ...s };
      let h = 0, done = false;
      while (h < maxHands) {
        const r = recommend(st);
        if (r.action === 'cashout') { hit++; done = true; break; }
        if (r.action === 'stop') { stop++; done = true; break; }
        const u = rng();
        const res = u < pB ? 'B' : u < pB + pP ? 'P' : 'T';
        const b3 = res === 'B' && rng() < pDr / pB;
        st.pnl += settle('B', r.amt, res, s.rules, b3);
        if (st.pnl > st.peak) st.peak = st.pnl;
        h++;
      }
      if (!done) open++;
      sumEnd += st.pnl;
    }
    return { hit: hit / sims, stop: stop / sims, open: open / sims, avgEnd: sumEnd / sims };
  }

  // Exact chance that the bold-play plan reaches the target from a given total (fresh-shoe odds after this hand).
  // Ties (and the EZ 3-card-7 push) leave the total unchanged, so they drop out of each step.
  function goalExact(s) {
    const o = FRESH8, ez = s.rules.ez, dr = ez ? o.dragon : 0;
    const pW = (o.banker - dr) / (o.banker - dr + o.player), pL = 1 - pW;
    const keyOf = (pnl, peak) => s.lockPct > 0 ? pnl + '|' + peak : '' + pnl;
    const memo = new Map();
    // Build every total the plan can reach from (pnl, peak), then solve V = pW*V(win) + pL*V(loss) by iteration.
    // Totals can repeat (EZ pays 1:1), so plain recursion would loop; iteration handles the cycles.
    return (pnl0, peak0) => {
      const k0 = keyOf(pnl0, peak0);
      if (memo.has(k0)) return memo.get(k0);
      const states = new Map(), queue = [[pnl0, peak0]];
      states.set(k0, null);
      while (queue.length) {
        const [pnl, peak] = queue.pop(), k = keyOf(pnl, peak);
        const r = recommend({ ...s, pnl, peak });
        if (r.action !== 'bet') { states.set(k, { v: r.action === 'cashout' ? 1 : 0, fixed: true }); continue; }
        const w = Math.round((pnl + (ez ? r.amt : r.amt * 0.95)) * 100) / 100, l = Math.round((pnl - r.amt) * 100) / 100;
        const kids = [[w, Math.max(peak, w)], [l, peak]];
        states.set(k, { v: 0, kw: keyOf(...kids[0]), kl: keyOf(...kids[1]) });
        for (const c of kids) { const kc = keyOf(...c); if (!states.has(kc)) { states.set(kc, null); queue.push(c); } }
        if (states.size > 60000) return NaN;
      }
      const live = [...states.values()].filter(x => !x.fixed);
      for (let it = 0; it < 2000; it++) {
        let d = 0;
        for (const x of live) { const v = pW * states.get(x.kw).v + pL * states.get(x.kl).v; d = Math.max(d, Math.abs(v - x.v)); x.v = v; }
        if (d < 1e-10) break;
      }
      const v = states.get(k0).v; memo.set(k0, v); return v;
    };
  }

  // Every choice for the next hand at bet size amt, from odds o (exact for the cards left).
  // goal = chance to reach the target if you make this choice now, then follow the plan.
  // Same seeded random numbers for every choice, so the differences are real, not noise.
  function choices(s, o, amt, sims = 2000) {
    const ez = s.rules.ez, tie = s.rules.tie, dr = ez ? o.dragon : 0;
    const opts = {
      B: [[o.banker - dr, ez ? amt : amt * 0.95], [dr, 0], [o.player, -amt], [o.tie, 0]],
      P: [[o.player, amt], [o.banker, -amt], [o.tie, 0]],
      T: [[o.tie, amt * tie], [1 - o.tie, -amt]],
      X: [[1, 0]],
    };
    const cache = new Map();
    const exact = s.mode === 'target' ? goalExact(s) : null;
    const goalFrom = pnl => {
      if (exact) { const v = exact(pnl, Math.max(s.peak || 0, pnl)); if (!Number.isNaN(v)) return v; }
      if (cache.has(pnl)) return cache.get(pnl);
      let v;
      if (s.target != null && pnl >= s.target) v = 1;
      else { let a = 20261220; const rng = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        v = simulate({ ...s, pnl, peak: Math.max(s.peak || 0, pnl) }, sims, 400, rng).hit; }
      cache.set(pnl, v); return v;
    };
    return Object.entries(opts).map(([side, outs]) => {
      const win = outs.filter(x => x[1] > 0).reduce((a, x) => a + x[0], 0);
      const ev = outs.reduce((a, x) => a + x[0] * x[1], 0);
      const goal = outs.reduce((a, x) => a + (x[0] > 0 ? x[0] * goalFrom(Math.round((s.pnl + x[1]) * 100) / 100) : 0), 0);
      return { side, amt: side === 'X' ? 0 : amt, win, per100: amt ? ev / amt * 100 : 0, goal, exact: !!exact };
    });
  }

  // ================= BLACKJACK =================
  const handVal = (sum, ace) => (ace && sum + 10 <= 21 ? sum + 10 : sum);
  const isSoft = (sum, ace) => ace && sum + 10 <= 21;
  const bjShoe = decks => { const s = new Array(11).fill(0); for (let r = 1; r <= 9; r++) s[r] = 4 * decks; s[10] = 16 * decks; return s; };
  const tot = s => { let n = 0; for (let r = 1; r <= 10; r++) if (s[r] > 0) n += s[r]; return n; };
  const HILO = r => (r >= 2 && r <= 6 ? 1 : r === 1 || r === 10 ? -1 : 0);

  class Engine {
    constructor(rules) { this.r = rules; this.dm = new Map(); this.dp = new Map(); this.pm = new Map(); }
    key(s) { return s.slice(1).join(','); }
    dealerFrom(sum, ace, s) {
      const v = handVal(sum, ace);
      if (v > 21) return [0, 0, 0, 0, 0, 1];
      if (v >= 18 || (v === 17 && !(isSoft(sum, ace) && this.r.h17))) { const o = [0, 0, 0, 0, 0, 0]; o[v - 17] = 1; return o; }
      const k = sum + '|' + (ace ? 1 : 0) + '|' + this.key(s);
      const c = this.dm.get(k); if (c) return c;
      const n = tot(s), res = [0, 0, 0, 0, 0, 0];
      for (let r = 1; r <= 10; r++) { if (s[r] <= 0) continue; const p = s[r] / n; s[r]--;
        const sub = this.dealerFrom(sum + r, ace || r === 1, s); s[r]++;
        for (let i = 0; i < 6; i++) res[i] += p * sub[i]; }
      this.dm.set(k, res); return res;
    }
    dealerProbs(up, s) {
      const k = up + '#' + this.key(s);
      const c = this.dp.get(k); if (c) return c;
      const ex = up === 1 ? 10 : up === 10 ? 1 : 0;
      const n = tot(s) - (ex ? Math.max(0, s[ex]) : 0), res = [0, 0, 0, 0, 0, 0];
      for (let r = 1; r <= 10; r++) { if (r === ex || s[r] <= 0) continue; const p = s[r] / n; s[r]--;
        const sub = this.dealerFrom(up + r, up === 1 || r === 1, s); s[r]++;
        for (let i = 0; i < 6; i++) res[i] += p * sub[i]; }
      this.dp.set(k, res); return res;
    }
    standEV(v, d) { let ev = d[5]; for (let i = 0; i < 5; i++) { const dv = 17 + i; ev += v > dv ? d[i] : v < dv ? -d[i] : 0; } return ev; }
    best(sum, ace, s, up) {
      const k = sum + '|' + (ace ? 1 : 0) + '|' + up + '|' + this.key(s);
      const c = this.pm.get(k); if (c !== undefined) return c;
      const v = handVal(sum, ace);
      const st = this.standEV(v, this.dealerProbs(up, s));
      const ev = v >= 21 ? st : Math.max(st, this.hitEV(sum, ace, s, up));
      this.pm.set(k, ev); return ev;
    }
    hitEV(sum, ace, s, up) {
      const n = tot(s); let ev = 0;
      for (let r = 1; r <= 10; r++) { if (s[r] <= 0) continue; const p = s[r] / n; s[r]--;
        const ns = sum + r, na = ace || r === 1;
        ev += handVal(ns, na) > 21 ? -p : p * this.best(ns, na, s, up); s[r]++; }
      return ev;
    }
    doubleEV(sum, ace, s, up) {
      const n = tot(s); let ev = 0;
      for (let r = 1; r <= 10; r++) { if (s[r] <= 0) continue; const p = s[r] / n; s[r]--;
        const ns = sum + r, na = ace || r === 1, v = handVal(ns, na);
        ev += v > 21 ? -p : p * this.standEV(v, this.dealerProbs(up, s)); s[r]++; }
      return 2 * ev;
    }
    splitEV(r0, s, up) {
      const n = tot(s); let one = 0;
      for (let r = 1; r <= 10; r++) { if (s[r] <= 0) continue; const p = s[r] / n; s[r]--;
        const sum = r0 + r, ace = r0 === 1 || r === 1;
        let v;
        if (r0 === 1 && !this.r.hitSplitAces) v = this.standEV(handVal(sum, ace), this.dealerProbs(up, s));
        else { v = this.best(sum, ace, s, up); if (this.r.das) v = Math.max(v, this.doubleEV(sum, ace, s, up)); }
        one += p * v; s[r]++; }
      return 2 * one;
    }
  }

  // Returns { info, options:[{a,ev}] } ; a in stand|hit|double|split|surrender
  function bjEvaluate(player, up, shoe, rules) {
    const s = shoe.slice(); for (const c of [...player, up]) s[c] = Math.max(0, s[c] - 1);
    const eng = new Engine(rules);
    let sum = 0, ace = false; for (const c of player) { sum += c; ace = ace || c === 1; }
    const v = handVal(sum, ace), two = player.length === 2, n = tot(s);
    const pBJ = up === 1 ? s[10] / n : up === 10 ? s[1] / n : 0;
    const info = { v, soft: isSoft(sum, ace), pBJ, bust: v > 21, natural: false, insurance: up === 1 ? 3 * (s[10] / n) - 1 : null };
    if (v > 21) return { info, options: [] };
    if (two && v === 21) { info.natural = true; return { info, options: [{ a: 'blackjack', ev: rules.bjPays * (1 - pBJ) }] }; }
    const opts = [{ a: 'stand', ev: eng.standEV(v, eng.dealerProbs(up, s)), stake: 1 }];
    if (v < 21) opts.push({ a: 'hit', ev: eng.hitEV(sum, ace, s, up), stake: 1 });
    if (two && v < 21) opts.push({ a: 'double', ev: eng.doubleEV(sum, ace, s, up), stake: 2 });
    if (two && player[0] === player[1]) opts.push({ a: 'split', ev: eng.splitEV(player[0], s, up), stake: 2 });
    if (two && rules.surrender) opts.push({ a: 'surrender', ev: -0.5, stake: 1 });
    if (!rules.peek && pBJ > 0) for (const o of opts) o.ev = o.a === 'surrender' ? (1 - pBJ) * -0.5 - pBJ : (1 - pBJ) * o.ev - pBJ * o.stake;
    opts.sort((a, b) => b.ev - a.ev);
    info.dealer = eng.dealerProbs(up, s);
    return { info, options: opts };
  }

  function bjHouseEdge(r) {
    let he = 0.0041;
    he += ({ 1: -0.0048, 2: -0.0019, 4: -0.0006, 5: -0.0002, 6: 0, 8: 0.0002 })[r.decks] ?? 0.0002;
    if (r.h17) he += 0.0020;
    if (r.surrender) he -= r.h17 ? 0.0009 : 0.0008;
    if (!r.das) he += 0.0014;
    if (!r.peek) he += 0.0011;
    if (r.bjPays === 1.2) he += 0.0136;
    return he;
  }

  // ---------- prediction strategies ----------
  // Each: (hist) => 'B' | 'P' | null. hist = results so far this shoe ('B','P','T'). Ties are ignored by
  // pattern players, so most strategies look only at the non-tie sequence.
  const nt = h => h.filter(x => x !== 'T');
  const opp = x => (x === 'B' ? 'P' : 'B');

  // Big Road columns from non-tie results.
  function bigRoad(seq) {
    const cols = [];
    for (const x of seq) { if (cols.length && cols[cols.length - 1].s === x) cols[cols.length - 1].n++; else cols.push({ s: x, n: 1 }); }
    return cols;
  }
  // Derived road colour for appending result x (k = 1 Big Eye Boy, 2 Small Road, 3 Cockroach Pig).
  // Standard rule: new column -> compare lengths of the two columns k apart (equal = red);
  // same column at row r -> red if column c-k has a cell at row r, or has no cell at row r-1 either; else blue.
  function derivedColour(cols, x, k) {
    const c = cols.map(o => o.n);
    let ci, row;
    if (c.length && cols[cols.length - 1].s === x) { ci = c.length - 1; row = c[ci] + 1; c[ci]++; }
    else { c.push(1); ci = c.length - 1; row = 1; }
    if (row === 1) {
      if (ci - k - 1 < 0) return null;
      return c[ci - 1] === c[ci - 1 - k] ? 'R' : 'U';
    }
    if (ci - k < 0) return null;
    const left = c[ci - k];
    if (left >= row) return 'R';
    return left < row - 1 ? 'R' : 'U';
  }
  function derivedRoadBet(hist, k) {
    const seq = nt(hist); if (seq.length < 6) return null;
    // Colour of the road's latest entry, then bet the outcome that repeats it.
    const lastCol = derivedColour(bigRoad(seq.slice(0, -1)), seq[seq.length - 1], k);
    if (!lastCol) return null;
    const cols = bigRoad(seq);
    const cB = derivedColour(cols, 'B', k), cP = derivedColour(cols, 'P', k);
    if (cB === lastCol && cP !== lastCol) return 'B';
    if (cP === lastCol && cB !== lastCol) return 'P';
    return null;
  }

  const PATTERNS = {
    'Always Banker': () => 'B',
    'Always Player': () => 'P',
    'Follow last': h => { const s = nt(h); return s.length ? s[s.length - 1] : null; },
    'Chop (opposite last)': h => { const s = nt(h); return s.length ? opp(s[s.length - 1]) : null; },
    'Ride streaks of 2+': h => { const s = nt(h); const n = s.length; return n >= 2 && s[n - 1] === s[n - 2] ? s[n - 1] : null; },
    'Ride streaks of 3+': h => { const s = nt(h); const n = s.length; return n >= 3 && s[n - 1] === s[n - 2] && s[n - 2] === s[n - 3] ? s[n - 1] : null; },
    'Break streaks of 3+': h => { const s = nt(h); const n = s.length; return n >= 3 && s[n - 1] === s[n - 2] && s[n - 2] === s[n - 3] ? opp(s[n - 1]) : null; },
    'Ping-pong (continue chop)': h => { const s = nt(h); const n = s.length; return n >= 3 && s[n - 1] !== s[n - 2] && s[n - 2] !== s[n - 3] ? opp(s[n - 1]) : null; },
    'Majority of last 5': h => { const s = nt(h).slice(-5); if (s.length < 5) return null; const b = s.filter(x => x === 'B').length; return b >= 3 ? 'B' : 'P'; },
    'Majority of last 10': h => { const s = nt(h).slice(-10); if (s.length < 10) return null; const b = s.filter(x => x === 'B').length; return b > 5 ? 'B' : b < 5 ? 'P' : null; },
    '"Due" (minority of last 10)': h => { const s = nt(h).slice(-10); if (s.length < 10) return null; const b = s.filter(x => x === 'B').length; return b > 5 ? 'P' : b < 5 ? 'B' : null; },
    'Skip 5, then follow majority': h => { if (h.length < 5) return null; const s = nt(h); const b = s.filter(x => x === 'B').length; return b * 2 > s.length ? 'B' : b * 2 < s.length ? 'P' : 'B'; },
    'Dragon (ride 4+)': h => { const s = nt(h); const n = s.length; return n >= 4 && s.slice(-4).every(x => x === s[n - 1]) ? s[n - 1] : null; },
    'Zigzag (BPBP -> continue)': h => { const s = nt(h).slice(-4); return s.length === 4 && s[0] !== s[1] && s[1] !== s[2] && s[2] !== s[3] ? opp(s[3]) : null; },
    '1-2 / 2-1 runs': h => { const cols = bigRoad(nt(h)); const n = cols.length; if (n < 2) return null; const a = cols[n - 2].n, b = cols[n - 1].n;
      if (a === 1 && b === 2) return opp(cols[n - 1].s); if (a === 2 && b === 1) return cols[n - 1].s; return null; },
    'Big Eye Boy road': h => derivedRoadBet(h, 1),
    'Small Road': h => derivedRoadBet(h, 2),
    'Cockroach Pig road': h => derivedRoadBet(h, 3),
    'All roads vote (red count)': h => { const seq = nt(h); if (seq.length < 8) return null; const cols = bigRoad(seq);
      let rb = 0, rp = 0; for (const k of [1, 2, 3]) { if (derivedColour(cols, 'B', k) === 'R') rb++; if (derivedColour(cols, 'P', k) === 'R') rp++; }
      return rb > rp ? 'B' : rp > rb ? 'P' : null; },
  };


  // Pattern-model call from a trained table: P(next = B | last k non-tie results).
  function markovCall(tab, k, hist) {
    const s = hist.filter(x => x !== 'T'); if (s.length < k) return null;
    const t = tab[k + ':' + s.slice(-k).join('')]; if (!t) return null;
    return { call: t.B >= t.P ? 'B' : 'P', pB: t.B / (t.B + t.P), n: t.B + t.P, key: s.slice(-k).join('') };
  }

  function money(x) { const a = Math.abs(x); const t = Number.isInteger(a) ? a.toFixed(0) : a.toFixed(2); return (x < 0 ? '-$' : x > 0 ? '+$' : '$') + t; }

  root.CA = { choices, goalExact, bval, bacShoe, bankerDraws, bacOutcomes, bacBets, FRESH8, settle, floorOf, recommend, simulate,
    handVal, isSoft, bjShoe, HILO, bjEvaluate, bjHouseEdge, money, PATTERNS, bigRoad, derivedColour, markovCall };
})(typeof window !== 'undefined' ? window : globalThis);

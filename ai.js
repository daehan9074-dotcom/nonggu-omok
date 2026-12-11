/* 농구게임 — AI. 규칙(rules.js)과 작전 파일(plays_data.js · plays.js)을 써서 다음 한 수를 고른다. 화면과 무관하다. */
const AI = (() => {
  'use strict';
  const R = typeof Rules !== 'undefined' ? Rules : require('./rules.js');
  const P = typeof Plays !== 'undefined' ? Plays : require('./plays.js');
  const DATA = typeof PlaysData !== 'undefined' ? PlaysData : require('./plays_data.js');

  const TURNOVER = 1.0;      // 볼을 뺏길 때의 손해(점)
  const KEEP = 0.7;          // 볼을 지킨 채 다음 턴으로 넘어갔을 때의 기대 점수

  const rimDist = p => { const c = R.center(p.q, p.r); return Math.hypot(c.x - R.RIM.x, c.y - R.RIM.y); };
  // 슛의 기대 점수. 3점 라인에서 한참 떨어진 딥쓰리는 실제 확률보다 더 낮게 쳐서 고르지 않게 한다
  const DEEP = 7.5;
  const shotEV = (s, p) => {
    const i = R.shotInfo(s, p);
    return i.p * i.pts * Math.max(0.2, 1 - 0.45 * Math.max(0, i.dist - DEEP));
  };
  const mates = s => s.players.filter(p => p.team === s.offense && p.id !== s.ball);
  // 오프볼 움직임 종류(컷인·스윙·스페이싱·스크린). 스윙으로 달렸거나 스크린을 선 선수는 그 턴에 패스를 못 받는다
  const KINDS = Object.keys(R.KINDS);
  const noCatch = p => p.did === 'swing' || p.did === 'screen';
  const NO_CATCH = 0.7;      // 이번 턴에 못 받는 선수의 받는 가치(다음 턴에는 받을 수 있으므로 0 은 아니다)
  const CUT_COST = 0.03;     // 컷인하고 못 받으면 다음 턴 이동이 준다

  // ───────── 작전: 공격할 때마다 작전 파일 하나를 골라 그 단계대로 움직인다 ─────────
  //  작전 파일의 '단계'가 이번 턴에 누가 어디로 갈지를 정하고(TARGET 만큼 그 칸을 좋게 본다),
  //  'AI 성향' 칸이 슛·패스를 고르는 기울기를 정한다:
  //   거리      거리별 슛을 얼마나 좋게 볼지 (골밑·미들·3점)
  //   해결      주로 해결할 역할 (그 선수의 슛과 그 선수에게 가는 패스를 더 좋게 본다)
  //   스크린    '스크리너' 역할이 볼 가진 선수의 수비에게 스크린을 걸러 가는 정도
  //   돌파      볼 가진 선수가 수비를 제치는 자리를 노리는 정도
  //   컷        '컷 선수' 역할이 골대 쪽으로 파고드는 정도
  //   자리      역할별로 자리 잡을 곳 (자리 이름 또는 [열, 줄])
  //   비우기    해결할 선수 주변을 비워 주는 정도
  //   슛 기준   슛을 고르는 기준을 올리거나(+) 내림(-)
  const BOOK = DATA.filter(p => p['AI 성향']);
  const TARGET = 0.08;       // 작전 단계가 정한 칸에 한 칸 가까워질 때마다 더하는 값
  const READ = 1.15;         // 작전의 '만약'이 권한 패스·슛을 이만큼 더 좋게 본다
  const colToQ = (col, r) => col - (r + (r & 1)) / 2;

  // 작전 파일 하나를 이번 공격에 맞게 편다: 역할 → 지금 선수 번호
  function setUp(s, play) {
    const prog = P.start(s, play), t = play['AI 성향'];
    const num = role => { const p = P.who(s, prog, role); return p ? p.num : null; };
    const nums = list => (list || []).map(num).filter(n => n !== null);
    const spots = {};
    for (const [role, sp] of Object.entries(t['자리'] || {})) {
      const n = num(role);
      if (n !== null) spots[n] = Array.isArray(sp) ? { q: colToQ(sp[0], sp[1]), r: sp[1] } : P.spotCell(sp, prog.side);
    }
    const z = t['거리'] || {};
    return { name: play['이름'], prog, clock: s.clock,
      zone: { inside: z['골밑'] || 1, mid: z['미들'] || 1, three: z['3점'] || 1 },
      focus: nums(t['해결']), screen: t['스크린'] || 0, screeners: nums(t['스크리너']), drive: t['돌파'] || 0,
      cut: t['컷'] || 0, cutters: nums(t['컷 선수']), spots, clear: t['비우기'] || 0, bar: t['슛 기준'] || 0 };
  }
  let plan = { k: null, play: null, src: null };

  // ───────── 패턴: 개발자 모드로 기록한 공격을 그대로 따라 둔다 ─────────
  //  패턴 묶음(patterns_data.js) + 이 기기에 저장된 패턴(setPatterns). 공격을 시작할 때 수비 대형에 맞는 패턴이 있으면
  //  PAT.rate 확률로 하나를 골라, 기록한 순서대로 이동·패스·슛을 한다. 길이 막히거나 패스가 위험하면 접고 평소대로 둔다.
  const BUNDLED = typeof PatternsData !== 'undefined' ? PatternsData
    : (typeof require !== 'undefined' ? (() => { try { return require('./patterns_data.js'); } catch (e) { return []; } })() : []);
  let PATTERNS = BUNDLED.slice();
  const PAT = {};             // 패턴을 따라 둘 때의 기준값(아래에서 채운다. 측정 도구가 바꿔 볼 수 있게 밖에 내놓는다)
  const usable = p => p && p.id && p['시작'] && Array.isArray(p['장면']) && p['볼'] === 'A1' &&
    p['장면'].some(sc => (sc['동작'] || []).some(a => a['종류'] === '슛'));
  function setPatterns(local) {
    const m = new Map(BUNDLED.map(p => [p.id, p]));
    for (const p of local || []) if (usable(p)) m.set(p.id, p);
    PATTERNS = [...m.values()];
  }
  PAT.rate = 0.5;       // 맞는 패턴이 있을 때 패턴으로 공격할 확률
  const FOLLOW = 0.5;         // 패턴이 정한 자리에 한 칸 가까워질 때마다 더하는 값(다른 판단보다 크게)
  PAT.passRisk = 0.4;  // 패턴의 패스가 이보다 위험하면 한 턴 기다리고, 그래도 위험하면 패턴을 접는다
  PAT.shotEV = 0.55;   // 패턴의 마지막 슛이 이보다 나쁘면(턴이 남았을 때) 패턴을 접는다
  PAT.holdRisk = 0.2;  // 기다리는 동안 볼을 뺏길 위험이 이보다 크면 패턴을 접는다
  const FORM_OF = { '맨투맨': 'man', '2-3 존': 'z23', '3-2 존': 'z32', '매치업 존': 'match' };
  // 그 패턴이 노리는 수비 대형: 이름에 2-3·3-2 가 있으면 그 존, 아니면 기록할 때 고른 대형
  function patForm(pat) {
    const n = pat['이름'] || '';
    if (/2\s*-\s*3/.test(n)) return 'z23';
    if (/3\s*-\s*2/.test(n)) return 'z32';
    return FORM_OF[pat['수비 대형']] || null;
  }
  function patFits(s, pat) {
    const want = patForm(pat), form = s.formation[R.other(s.offense)];
    return !want || want === form || (want === 'man' && form === 'match');
  }
  const lastPat = { A: null, B: null };
  const byNum = (s, n) => R.byId(s, s.offense + n);
  const patOn = pl => !!(pl && pl.pat && !pl.pat.off);

  // 패턴 하나를 이번 공격의 할 일 목록으로 편다: 이동(선수 번호 → 칸) · 패스 · 슛
  function setUpPattern(s, pat) {
    const acts = [], cellOf = a => ({ q: colToQ(a[0], a[1]), r: a[1] });
    for (const p of s.players) {
      if (p.team !== s.offense) continue;
      const st = pat['시작']['A' + p.num];
      if (!st) return null;
      const c = cellOf(st);
      if (c.q !== p.q || c.r !== p.r) acts.push({ type: 'move', num: p.num, to: c });   // 시작 자리가 다르면 먼저 그 자리로
    }
    for (const sc of pat['장면']) for (const a of sc['동작'] || []) {
      if (a['종류'] === '이동') { if (a['선수'][0] === 'A') acts.push({ type: 'move', num: +a['선수'].slice(1), to: cellOf(a['로']) }); }
      else if (a['종류'] === '패스') acts.push({ type: 'pass', from: +a['에서'].slice(1), to: +a['로'].slice(1) });
      else if (a['종류'] === '슛') acts.push({ type: 'shot', num: +a['선수'].slice(1) });
    }
    return { name: '패턴: ' + (pat['이름'] || '이름 없음'), prog: { done: true }, clock: s.clock,
      zone: { inside: 1, mid: 1, three: 1 }, focus: [], screen: 0, screeners: [], drive: 0,
      cut: 0, cutters: [], spots: {}, clear: 0, bar: 0, pat: { id: pat.id, acts, off: false, wait: 0, turn: null } };
  }

  // 지금 할 일. 도착한 이동은 끝난 것으로 표시한다
  //  nb    다음 볼 처리(패스·슛)
  //  pend  이번에 움직일 이동들(선수마다 첫 번째 것). 볼 처리와 상관없는 선수는 볼 처리를 기다리지 않고 자기 이동을 이어 간다.
  //        볼 처리에 끼는 선수(주는·받는·쏘는 선수)는 그 볼 처리가 끝나야 그다음 이동을 한다
  //  ready 다음 볼 처리에 끼는 선수들이 제자리에 왔는가(다른 선수의 이동은 기다리지 않는다)
  function patState(s, pl) {
    const held = new Set(), first = new Set(), pend = [];
    let nb = null, ready = true;
    for (const a of pl.pat.acts) {
      if (a.done) continue;
      if (a.type !== 'move') {
        if (!nb) nb = a;
        for (const n of a.type === 'pass' ? [a.from, a.to] : [a.num]) held.add(n);
        continue;
      }
      if (first.has(a.num) || held.has(a.num)) continue;
      const p = byNum(s, a.num);
      if (p.q === a.to.q && p.r === a.to.r) { a.done = true; continue; }
      first.add(a.num); pend.push(a);
      if (!nb) ready = false;          // 볼 처리 앞의 이동
    }
    // 볼 처리 앞의 이동 중 그 볼 처리와 상관없는 선수의 것은 기다리지 않는다
    if (nb && !ready) {
      const inv = nb.type === 'pass' ? [nb.from, nb.to] : [nb.num];
      const before = pl.pat.acts.slice(0, pl.pat.acts.indexOf(nb));
      ready = !before.some(a => !a.done && a.type === 'move' && inv.includes(a.num));
    }
    return { nb, pend, ready: !!nb && ready };
  }

  // goal 까지의 실제 거리(상대 선수는 못 지나간다)를 돌려주는 함수
  function geoTo(s, team, goal) {
    const dist = new Map([[R.key(goal.q, goal.r), 0]]), open = [goal];
    while (open.length) {
      const c = open.shift(), d = dist.get(R.key(c.q, c.r));
      for (const [dq, dr] of NEAR) {
        const q = c.q + dq, r = c.r + dr, k = R.key(q, r);
        if (!R.cells.has(k) || dist.has(k)) continue;
        const o = R.playerAt(s, q, r);
        if (o && o.team !== team) continue;
        dist.set(k, d + 1); open.push({ q, r });
      }
    }
    return c => { const v = dist.get(R.key(c.q, c.r)); return v === undefined ? 99 : v; };
  }
  // 그 선수가 이번에 패턴 자리 쪽으로 한 칸이라도 다가갈 수 있는가
  function patCanStep(s, p, g) {
    const d0 = g(p);
    for (const kind of [undefined, ...KINDS.filter(k => R.kindOk(s, p, k))])
      for (const c of R.reachable(s, p, kind).values()) if (g(c) < d0) return true;
    return false;
  }

  // 이번 공격의 작전. 공격이 바뀔 때마다 직전과 다른 것을 무작위로 고른다.
  function planFor(s) {
    const k = s.offense + ':' + s.poss[s.offense];
    if (plan.k !== k) {
      // 수비 대형에 맞는 패턴이 있으면(직전에 쓴 것은 빼고) 패턴으로 공격한다
      let play = null;
      const fit = s.clock === R.SHOT_CLOCK ? PATTERNS.filter(p => p.id !== lastPat[s.offense] && usable(p) && patFits(s, p)) : [];
      if (fit.length && Math.random() < PAT.rate) {
        const pat = fit[Math.floor(Math.random() * fit.length)];
        play = setUpPattern(s, pat);
        if (play) lastPat[s.offense] = pat.id;
      }
      if (play) plan = { k, src: null, play };
      else {
        lastPat[s.offense] = null;
        const pool = BOOK.filter(p => p !== plan.src);
        const src = pool[Math.floor(Math.random() * pool.length)];
        plan = { k, src, play: setUp(s, src) };
      }
    }
    // 작전 단계를 공격 턴에 맞춘다. 공격 리바운드 뒤(남은 턴이 다시 늘었다)에는 작전을 끝낸다
    const pl = plan.play;
    if (s.clock > pl.clock && pl.pat && !pl.pat.off) { pl.pat.off = true; pl.pat.why = '공격 리바운드'; }
    if (s.clock > pl.clock) pl.prog.done = true;
    for (; pl.clock > s.clock; pl.clock--) P.advance(pl.prog);
    pl.clock = s.clock;
    return pl;
  }
  const playName = s => planFor(s).name;
  // 지금 공격이 패턴인지, 얼마나 남았는지(측정·화면용)
  const planInfo = s => {
    const pl = planFor(s);
    return pl.pat ? { pattern: true, name: pl.name, left: pl.pat.acts.filter(a => !a.done).length, off: pl.pat.off, why: pl.pat.why || null, gaveUp: pl.pat.acts.filter(a => a.stuck >= 2).length } : { pattern: false, name: pl.name };
  };

  const spotOf = (pl, p) => (pl.spots && pl.spots[p.num]) || null;
  const isFocus = (pl, p) => !!(pl && pl.focus && pl.focus.includes(p.num));

  // 작전을 반영한 슛의 가치
  const playEV = (s, p, pl) => {
    const i = R.shotInfo(s, p);
    let v = i.p * i.pts * Math.max(0.2, 1 - 0.45 * Math.max(0, i.dist - DEEP));
    if (pl) v *= pl.zone[i.zone] * (isFocus(pl, p) ? 1.2 : 1);
    return v;
  };

  // 선수를 잠깐 다른 칸에 놓고 계산한 뒤 되돌린다
  function at(p, q, r, fn) {
    const oq = p.q, or = p.r;
    p.q = q; p.r = r;
    const v = fn();
    p.q = oq; p.r = or;
    return v;
  }

  // 패스가 끊길 확률을 수비의 대응까지 넣어 본다: 패스 길 근처의 수비가 가장 좋은 칸으로 한 칸 뛰어들었을 때의 값
  const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];
  function passRisk(s, h, m) {
    let worst = R.passInfo(s, h, m).p;
    const keep = s.react;
    for (const d of s.players) {
      if (d.team === s.offense || !R.nearPass(s, h, m, d)) continue;
      const oq = d.q, or = d.r;
      for (const [dq, dr] of NEAR) {
        const q = oq + dq, r = or + dr;
        if (!R.cells.has(R.key(q, r)) || R.playerAt(s, q, r)) continue;
        d.q = q; d.r = r;
        s.react = { kind: 'pass', to: m.id, moved: d.id, q: oq, r: or };
        worst = Math.max(worst, R.passInfo(s, h, m).p);
      }
      d.q = oq; d.r = or;
    }
    s.react = keep;
    // 수비가 늘 가장 좋은 칸으로 뛰어드는 것은 아니므로 지금 값과 최악의 값을 섞는다
    return 0.4 * R.passInfo(s, h, m).p + 0.6 * worst;
  }

  // 이동을 따질 때 쓰는 빠른 어림: 골밑으로 넣는 패스는 길 근처에 수비가 있으면 끊길 위험을 크게 본다
  function quickRisk(s, h, m) {
    const p = R.passInfo(s, h, m).p;
    if (rimDist(m) > 3.5) return Math.min(0.9, p + 0.08);
    return s.players.some(d => d.team !== s.offense && R.nearPass(s, h, m, d)) ? Math.max(p, 0.35) : p;
  }

  // 공격이 지금 배치에서 낼 수 있는 기대 점수. 공격은 키우려 하고 수비는 줄이려 한다.
  function threat(s, pl) {
    const h = R.byId(s, s.ball);
    const evH = playEV(s, h, pl);
    const recv = mates(s)
      .map(m => (1 - quickRisk(s, h, m)) * playEV(s, m, pl) * (R.laneClear(s, m) ? 1 : 0.75) * (noCatch(m) ? NO_CATCH : 1))
      .sort((a, b) => b - a);
    let v = Math.max(evH, 0.9 * recv[0]) + 0.25 * recv[1] + 0.1 * Math.min(evH, recv[0]);
    // 볼 가진 선수 앞이 비어 있으면 골대에 가까울수록 위험하다
    if (R.laneClear(s, h)) v += 0.25 * Math.max(0, 1 - rimDist(h) / 8);
    return v;
  }

  // ───────── 이동 단계: 가장 이득인 한 걸음 (없으면 null → 이동 끝) ─────────
  function nextMove(s) {
    const offense = R.movingTeam(s) === s.offense;
    const sign = offense ? 1 : -1;
    const pl = offense ? planFor(s) : null;
    const h0 = R.byId(s, s.ball);
    // 작전 단계가 정한 이번 턴의 목표 칸: 선수 id → 칸
    const goals = {}, later = new Set();
    if (offense && !pl.prog.done) for (const g of P.targets(s, pl.prog)) {
      if (!g.id) continue;
      if (g.after && !s.after) later.add(g.id);          // '패스 후' 움직임은 패스가 나갈 때까지 아껴 둔다
      else if (g.goal) goals[g.id] = g.goal;
    }
    // 패턴을 따라 두는 중: 선수 id → 이번에 갈 자리까지의 거리 함수
    let pat = null;
    if (offense && patOn(pl)) {
      let st = patState(s, pl);
      const geo = a => geoTo(s, s.offense, a.to);
      // 턴을 시작할 때 한 번: 두 턴 연속 한 칸도 못 다가간 이동은 포기하고 다음으로 넘어간다
      if (!s.after && s.history.length === 0 && pl.pat.turn !== s.clock) {
        pl.pat.turn = s.clock;
        let gaveUp = false;
        for (const a of st.pend) {
          const p = byNum(s, a.num);
          if (!R.canMove(s, p)) continue;
          a.stuck = patCanStep(s, p, geo(a)) ? 0 : (a.stuck || 0) + 1;
          if (a.stuck >= 2) { a.done = true; gaveUp = true; }
        }
        if (gaveUp) st = patState(s, pl);
      }
      pat = {};
      for (const a of st.pend) pat[byNum(s, a.num).id] = geo(a);
    }
    // 아껴 둔 선수 몫의 이동은 남겨 둔다
    if (later.size && s.movesLeft <= later.size && s.history.length) return null;
    // 3초 룰: 페인트존에서 나가야 하는 선수부터 밖으로 뺀다
    if (offense) {
      const out = R.mustLeave(s).find(p => R.canMove(s, p));
      if (out) {
        let pick = null;
        for (const c of R.reachable(s, out).values()) {
          if (R.inPaint(c)) continue;
          const v = at(out, c.q, c.r, () => threat(s, pl));
          if (!pick || v > pick.v) pick = { id: out.id, q: c.q, r: c.r, v };
        }
        if (pick) return pick;
      }
    }
    const base = threat(s, pl) * sign;
    let best = null;
    for (const p of s.players) {
      if (!R.canMove(s, p) || later.has(p.id)) continue;
      const mustOut = offense && (s.mustOut || []).includes(p.id);       // 3초 룰로 나가야 하는 선수
      // 볼 없는 공격수는 기본 이동에 더해 움직임 종류별 범위도 본다
      const kinds = offense ? [undefined, ...KINDS.filter(k => R.kindOk(s, p, k))] : [undefined];
      const seen = new Set();
      for (const kind of kinds) for (const c of R.reachable(s, p, kind).values()) {
        if (mustOut && R.inPaint(c)) continue;                            // 페인트존 안에서 맴돌지 않는다
        // 기본 이동으로 갈 수 있는 칸은 대가가 없는 기본 이동으로 간다(스페이싱만 예외: 자리 잡는 이점이 있다)
        const ck = R.key(c.q, c.r);
        if (kind && kind !== 'space' && seen.has(ck)) continue;
        if (!kind) seen.add(ck);
        // 종류의 효과를 넣어 본다: 못 받는 턴(스윙·스크린), 자리 잡은 슛(스페이싱)
        const did0 = p.did, sp0 = p.spaced;
        if (kind) { p.did = kind; if (kind === 'space') p.spaced = 2; }
        let v = at(p, c.q, c.r, () => threat(s, pl)) * sign;
        p.did = did0; p.spaced = sp0;
        if (kind === 'cut') v -= CUT_COST;
        if (offense) {
          if (R.driveAt(s, p, c.q, c.r)) v += 0.15 + (p.id === s.ball ? (pl.drive || 0) : 0);   // 추가 이동이 생기는 자리
          const goal = goals[p.id];
          if (goal) v += TARGET * (R.hexDist(p, goal) - R.hexDist(c, goal));   // 작전 단계의 목표 칸으로
          if (p.id !== s.ball) {
            // 스크린: 볼 가진 선수 근처의 수비 옆에 가서 선다
            if (pl.screen && pl.screeners.includes(p.num)) {
              const on = x => s.players.some(d => d.team !== s.offense && R.hexDist(d, h0) <= 2 && R.hexDist(d, x) === 1);
              if (on(c) && !on(p)) v += pl.screen;
              else if (on(p) && !on(c)) v -= pl.screen;                   // 걸어 둔 스크린은 풀지 않는다
            }
            // 컷인: 골대 쪽으로 파고든다
            if (pl.cut && pl.cutters.includes(p.num)) v += pl.cut * (rimDist(p) - rimDist(c)) / 3;
            // 자리 잡기
            const spot = spotOf(pl, p);
            if (spot && !goal) v += 0.06 * (R.hexDist(p, spot) - R.hexDist(c, spot));
            // 해결할 선수 주변 비워 주기
            if (pl.clear && isFocus(pl, h0)) v += pl.clear * (Math.min(4, R.hexDist(c, h0)) - Math.min(4, R.hexDist(p, h0)));
          }
          if (pat) {
            const g = pat[p.id];
            if (g) v += FOLLOW * (g(p) - g(c));                            // 패턴이 정한 자리로
            else v -= p.id === s.ball ? 0.05 : 0.12;                      // 패턴에 없는 움직임은 삼간다
          }
          v += (Math.random() - 0.5) * 0.05;                              // 같은 값이면 매번 다르게
          if (mates(s).some(m => m.id !== p.id && R.hexDist(m, c) === 1)) v -= 0.04;   // 뭉치지 않기
          if (p.id === s.ball) v -= 0.3 * at(p, c.q, c.r, () => R.holdInfo(s).p);       // 수비 틈으로 들어가지 않기
        }
        if (!offense) {
          // 멀리서 달려들 때: 옆 칸까지 붙으면 옆으로 뚫리므로 조금 꺼리고, 2칸 거리는 조금 선호한다
          const kd = R.closeKind(s, p, c.q, c.r);
          if (kd === 'shot') v -= 0.12; else if (kd === 'drive') v += 0.04;
        }
        if (!best || v > best.v) best = { id: p.id, q: c.q, r: c.r, v, kind };
      }
    }
    if (!best) return null;
    // 턴마다 한 명은 움직여야 한다. 그 뒤로는 나아질 때만 더 움직인다.
    // 패스 후 이동은 안 써도 되므로 나아질 때만 움직인다.
    if ((!s.after && s.history.length === 0) || best.v > base + 0.02) return best;
    return null;
  }

  // 추가 이동(드리블 돌파 / 오프볼 스크린)으로 갈 가장 좋은 칸
  function extraBest(s, id, phase) {
    const keepPhase = s.phase, keepMover = s.offMover;
    s.phase = phase; s.offMover = phase === 'offmove' ? id : null;
    const p = R.byId(s, id), h = R.byId(s, s.ball);
    let best = null;
    // 패턴을 따라 두는 중이면 패턴 자리 쪽으로 가장 많이 다가가는 칸
    const pl = planFor(s);
    const pa = patOn(pl) ? patState(s, pl).pend.find(a => a.num === p.num) : null;
    if (pa) {
      const g = geoTo(s, s.offense, pa.to), d0 = g(p);
      for (const c of R.reachable(s, p).values()) { const v = d0 - g(c); if (v > 0 && (!best || v > best.v)) best = { q: c.q, r: c.r, v, pat: true }; }
      s.phase = keepPhase; s.offMover = keepMover;
      return best;
    }
    for (const c of R.reachable(s, p).values()) {
      const v = at(p, c.q, c.r, () => (id === s.ball
        ? shotEV(s, p) - 0.07 * 2
        : (1 - R.passInfo(s, h, p).p) * shotEV(s, p) * (R.laneClear(s, p) ? 1.15 : 0.8)));
      if (!best || v > best.v) best = { q: c.q, r: c.r, v };
    }
    s.phase = keepPhase; s.offMover = keepMover;
    return best;
  }

  // 추가 이동 중: 갈 칸
  function extraCell(s) {
    return s.phase === 'drive' ? extraBest(s, s.ball, 'drive') : extraBest(s, s.offMover, 'offmove');
  }

  // 남은 턴이 많을수록 더 좋은 슛을 기다린다
  const shotBar = s => 0.55 + 0.1 * (s.clock - 1) + (planFor(s).bar || 0);

  // 가장 좋은 패스 { to, v } (v = 그 패스의 기대 점수)
  function bestPass(s, h, pl, tipTo) {
    let best = null;
    for (const m of mates(s)) {
      if (noCatch(m)) continue;                                           // 이번 턴에는 못 받는 선수
      const risk = passRisk(s, h, m);
      const evM = shotEV(s, m);
      let gain = R.canCatchShoot(s, m) ? Math.max(evM, KEEP) : KEEP + 0.3 * (evM - shotEV(s, h));
      if (isFocus(pl, m)) gain *= 1.2;                                    // 해결할 선수에게 볼을 준다
      if (m.id === tipTo) gain *= READ;                                   // 작전이 권한 패스
      const v = (1 - risk) * gain - risk * TURNOVER + (Math.random() - 0.5) * 0.04;
      if (!best || v > best.v) best = { to: m.id, v };
    }
    return best;
  }

  // 패턴을 따라 두는 중의 볼 처리. null 을 돌려주면 패턴을 접고 평소대로 고른다
  function patDecide(s, pl, h) {
    const st = patState(s, pl), nb = st.nb, ready = st.ready;
    const quit = why => { pl.pat.off = true; pl.pat.why = why + ' (' + pl.pat.acts.filter(a => a.done).length + '/' + pl.pat.acts.length + ')'; return null; };
    if (!nb) return quit('할 일 끝');
    if (s.phase === 'catch') {
      if (ready && nb.type === 'shot' && nb.num === h.num && R.canCatchShoot(s, h)) { nb.done = true; return { type: 'shoot' }; }
      if (ready && nb.type === 'pass' && nb.from === h.num && R.canPassAgain(s)) {
        const to = byNum(s, nb.to);
        if (!noCatch(to) && passRisk(s, h, to) <= PAT.passRisk) { nb.done = true; return { type: 'pass', to: to.id }; }
      }
      return { type: 'hold' };
    }
    if (R.mustShoot(s)) return quit('남은 턴 없음');
    // 추가 이동(돌파·스크린)으로 패턴 자리에 더 다가갈 수 있으면 쓴다
    if (R.canDrive(s) && R.driveRisk(s) < 0.3 && st.pend.some(a => a.num === h.num) && extraBest(s, s.ball, 'drive')) return { type: 'drive' };
    for (const id of R.offMovers(s)) if (st.pend.some(a => a.num === R.byId(s, id).num) && extraBest(s, id, 'offmove')) return { type: 'offMove', id };
    if (ready && nb.type === 'shot') {
      if (nb.num !== h.num) return quit('슛할 선수가 볼이 없음');
      if (!R.noShot(s)) {
        if (shotEV(s, h) < PAT.shotEV && s.clock > 2) return quit('마지막 슛이 나쁨');
        nb.done = true;
        return { type: 'shoot' };
      }
    } else if (ready && nb.type === 'pass') {
      if (nb.from !== h.num) return quit('패스할 선수가 볼이 없음');
      const to = byNum(s, nb.to);
      if (!noCatch(to)) {
        if (passRisk(s, h, to) <= PAT.passRisk) { nb.done = true; return { type: 'pass', to: to.id }; }
        if (++pl.pat.wait > 1) return quit('패스가 위험');
      }
    }
    return R.holdInfo(s).p < PAT.holdRisk ? { type: 'hold' } : quit('기다리다 뺏길 위험');     // 기다린다
  }

  // ───────── 볼 처리: 보유 / 패스 / 슛 / 추가 이동 ─────────
  function decide(s) {
    const h = R.byId(s, s.ball);
    const pl0 = planFor(s);
    if (patOn(pl0)) { const d = patDecide(s, pl0, h); if (d) return d; }
    const evS = R.noShot(s) ? -1 : shotEV(s, h) + 0.15 * (1 - R.shotInfo(s, h).p);

    if (s.phase === 'catch') {
      if (R.canCatchShoot(s, h) && evS >= shotBar(s) - 0.15) return { type: 'shoot' };
      // 연속 패스: 지키는 것(KEEP)보다 분명히 나을 때만 한 번 더 돌린다
      if (R.canPassAgain(s)) {
        const b = bestPass(s, h, planFor(s), null);
        if (b && b.v > KEEP + 0.08) return { type: 'pass', to: b.to };
      }
      return { type: 'hold' };
    }
    if (R.mustShoot(s)) return { type: 'shoot' };

    // 추가 이동을 쓸 수 있으면 먼저 쓴다
    if (R.canDrive(s)) {
      const b = extraBest(s, s.ball, 'drive');
      if (b && b.v > shotEV(s, h) + 0.05 && R.driveRisk(s) < 0.3) return { type: 'drive' };   // 둘러싸여 뺏길 위험이 크면 돌파하지 않는다
    }
    for (const id of R.offMovers(s)) {
      const p = R.byId(s, id);
      const now = (1 - R.passInfo(s, h, p).p) * shotEV(s, p);
      const b = extraBest(s, id, 'offmove');
      if (b && b.v > now + 0.05) return { type: 'offMove', id };
    }

    if (evS >= shotBar(s)) return { type: 'shoot' };

    const hold = R.holdInfo(s).p;
    const pl = planFor(s);
    // 작전의 '만약'이 지금 권하는 볼 처리(아니면·압박 탈출은 빼고)
    const tip = pl.prog.done ? null : P.read(s, pl.prog);
    const tipTo = tip && tip.type === 'pass' && tip.why !== '아니면' && tip.why !== '압박 탈출' ? tip.to : null;
    // 해결할 선수가 볼을 갖고 있으면 조금 더 끌고 간다
    let best = { type: 'hold', v: (1 - hold) * KEEP * (isFocus(pl, h) ? 1.1 : 1) - hold * TURNOVER };
    const bp = bestPass(s, h, pl, tipTo);
    if (bp && bp.v > best.v) best = { type: 'pass', to: bp.to, v: bp.v };
    // 보유도 패스도 위험하면 그냥 쏜다
    if (!R.noShot(s) && evS > best.v) return { type: 'shoot' };
    return best.type === 'pass' ? { type: 'pass', to: best.to } : { type: 'hold' };
  }

  // ───────── 대응(수비): 슛·패스가 나가는 순간 한 명을 한 칸 (없으면 null → 그대로 판정) ─────────
  function react(s) {
    const h = R.byId(s, s.ball);
    const pass = s.react.kind === 'pass';
    const info = pass ? null : R.shotInfo(s, h);
    const value = pv => (pass ? pv.p : -pv.p * info.pts + (pv.box ? 0.3 * (1 - pv.p) : 0));
    const base = pass ? R.passInfo(s, h, R.byId(s, s.react.to)).p : -info.p * info.pts;
    let best = null;
    for (const p of s.players) {
      for (const c of R.reactCells(s, p).values()) {
        const v = value(R.reactPreview(s, p, c.q, c.r));
        if (!best || v > best.v) best = { id: p.id, q: c.q, r: c.r, v };
      }
    }
    return best && best.v > base + 0.005 ? best : null;
  }

  return { nextMove, decide, extraCell, react, threat, playName, planInfo, setPatterns, PAT, BOOK };
})();

if (typeof module !== 'undefined') module.exports = AI;

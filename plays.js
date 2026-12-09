/* 농구게임 — 작전 실행기. 작전 파일(plays_data.js)을 읽어 "이번 턴에 누가 어디로, 볼은 어떻게"를 알려 준다.
   rules.js 처럼 화면과 무관한 순수 계산만 둔다(Node·온라인 서버에서도 같은 파일을 쓴다).

   작전 파일에서 쓸 수 있는 말은 아래 표에 있는 것뿐이다. 모르는 말은 check() 가 오류로 알려 준다.
   · 역할   ROLES
   · 자리   SPOTS 이름(앞에 '볼 쪽'·'반대쪽'·'왼'·'오') / [열, 줄] / 움직임 말(MOVES) / "<역할> 수비의 옆|뒤"
   · 조건   CONDS
   · 하기   "슛" · "보유" · "돌파" · "<역할>에게 패스"
   · 움직임에 "때": "패스 후" 를 붙이면 그 턴에 패스가 나간 뒤(수비 턴 전)에 움직인다
   · 단계에 "받은 뒤": [{조건, 하기}] 를 두면 패스를 받은 선수가 그 순서로 고른다(바로 슛·연속 패스)   */
const Plays = (() => {
  'use strict';
  const R = typeof Rules !== 'undefined' ? Rules : require('./rules.js');

  const MID_X = R.RIM.x;
  const colToQ = (col, r) => col - (r + (r & 1)) / 2;
  const cellAt = (col, r) => ({ q: colToQ(col, r), r });
  const xy = p => R.center(p.q, p.r);
  const rimDist = p => { const c = xy(p); return Math.hypot(c.x - R.RIM.x, c.y - R.RIM.y); };
  const offense = s => s.players.filter(p => p.team === s.offense);
  const defense = s => s.players.filter(p => p.team !== s.offense);

  // ───────── 자리 이름 (오른쪽 기준 [열, 줄]. 왼쪽은 뒤집는다) ─────────
  const SPOTS = {
    '탑': [6, 11], '45도': [10, 7], '윙': [11, 5], '코너': [12, 1],
    '엘보': [8, 5], '하이포스트': [6, 5], '로우포스트': [8, 3], '골밑': [6, 2], '쇼트코너': [10, 1],
  };
  const mirror = ([col, r]) => [((r & 1) ? 12 : 11) - col, r];
  // side: +1 오른쪽, -1 왼쪽
  function spotCell(name, side) {
    let m = /^(볼 쪽|반대쪽|왼|오)\s+(.+)$/.exec(name), sd = side, base = name;
    if (m) { base = m[2]; sd = m[1] === '볼 쪽' ? side : m[1] === '반대쪽' ? -side : m[1] === '오' ? 1 : -1; }
    const at = SPOTS[base];
    if (!at) return null;
    const [col, r] = sd > 0 ? at : mirror(at);
    return cellAt(col, r);
  }

  // ───────── 역할: 작전을 시작할 때 지금 위치·능력치로 정하고 끝까지 유지한다 ─────────
  const ROLES = ['볼 가진 선수', '핸들러', '가장 큰 선수', '두 번째 큰 선수', '가까운 큰 선수', '먼 큰 선수',
    '가장 좋은 슈터', '볼 쪽 윙', '반대쪽 윙', '볼 쪽 위 선수', '볼 쪽 아래 선수'];

  function assignRoles(s, play) {
    const h = R.byId(s, s.ball);
    const rest = offense(s).filter(p => p.id !== h.id);
    const tall = rest.slice().sort((a, b) => b.stats.height - a.stats.height);
    const bigs = tall.slice(0, 2), wings = tall.slice(2);
    const near = bigs.slice().sort((a, b) => R.hexDist(a, h) - R.hexDist(b, h));
    const roles = {
      '핸들러': h.id, '가장 큰 선수': bigs[0].id, '두 번째 큰 선수': bigs[1].id,
      '가까운 큰 선수': near[0].id, '먼 큰 선수': near[1].id,
      '가장 좋은 슈터': wings.slice().sort((a, b) => b.stats.three - a.stats.three)[0].id,
    };
    // 볼 쪽(작전이 벌어지는 쪽): '쪽 기준' 역할이 서 있는 쪽. 없으면 볼 가진 선수 쪽, 가운데면 오른쪽
    const sideOf = p => (xy(p).x >= MID_X ? 1 : -1);
    const basis = play['쪽 기준'] && roles[play['쪽 기준']];
    const side = basis ? sideOf(R.byId(s, basis)) : (Math.abs(xy(h).x - MID_X) > 1 ? sideOf(h) : 1);
    const w = wings.slice().sort((a, b) => side * (xy(b).x - xy(a).x));
    roles['볼 쪽 윙'] = w[0].id; roles['반대쪽 윙'] = w[1].id;
    // 볼 쪽에 위·아래로 선 두 선수(전술노트 A2). 볼 쪽에 둘이 없으면 볼 쪽 윙과 가까운 큰 선수
    const same = rest.filter(p => side * (xy(p).x - MID_X) > 0.5).sort((a, b) => xy(b).y - xy(a).y);
    roles['볼 쪽 위 선수'] = same.length >= 2 ? same[0].id : w[0].id;
    roles['볼 쪽 아래 선수'] = same.length >= 2 ? same[same.length - 1].id : near[0].id;
    return { roles, side };
  }

  // 진행 상태: 어느 단계인지, 역할이 누구인지
  function start(s, play) {
    const { roles, side } = assignRoles(s, play);
    return { play, roles, side, step: 0, done: false, alias: {}, log: [], turnDone: {}, pending: {}, branch: false };
  }

  function who(s, prog, role) {
    if (role === '볼 가진 선수') return R.byId(s, s.ball);
    const id = prog.roles[role] || prog.alias[role];
    return id ? R.byId(s, id) : null;
  }
  const knownRole = (play, role) => ROLES.includes(role) ||
    (play['단계'] || []).some(st => (st['움직임'] || []).some(m => m['별명'] === role));

  // 그 선수를 막는 수비: 가장 가까운 수비(같으면 골대 쪽)
  function markerOf(s, p) {
    return defense(s).slice().sort((a, b) => R.hexDist(a, p) - R.hexDist(b, p) || rimDist(a) - rimDist(b))[0];
  }

  // 선수를 잠깐 다른 칸에 놓고 계산한 뒤 되돌린다
  function at(p, c, fn) {
    const oq = p.q, or = p.r;
    p.q = c.q; p.r = c.r;
    const v = fn();
    p.q = oq; p.r = or;
    return v;
  }
  // 패스가 끊길 확률. 패스가 나가는 순간 길 근처의 수비가 한 칸 뛰어드는 것까지 넣어 본다(지금 값 40% + 최악 60%)
  function passP(s, to) {
    const h = R.byId(s, s.ball);
    const now = R.passInfo(s, h, to).p;
    let worst = now;
    const keep = s.react;
    for (const d of defense(s)) {
      if (!R.nearPass(s, h, to, d)) continue;
      const oq = d.q, or = d.r;
      for (const c of R.cells.values()) {
        if (R.hexDist(c, { q: oq, r: or }) !== 1 || R.playerAt(s, c.q, c.r)) continue;
        d.q = c.q; d.r = c.r;
        s.react = { kind: 'pass', to: to.id, moved: d.id, q: oq, r: or };
        worst = Math.max(worst, R.passInfo(s, h, to).p);
      }
      d.q = oq; d.r = or;
    }
    s.react = keep;
    return 0.4 * now + 0.6 * worst;
  }
  const shotEV = (s, p) => { const i = R.shotInfo(s, p); return i.p * i.pts; };
  const tight = (s, p) => defense(s).some(d => R.hexDist(d, p) === 1);

  // ───────── 움직임 말: 정해진 칸이 아니라 "갈 수 있는 칸 중 가장 좋은 칸"을 고르는 움직임 ─────────
  //  돌려주는 값: { cell, blocked(막힌 이유) } / cell 이 null 이면 제자리
  const MOVES = {
    // 볼 가진 선수: 골대 쪽으로 파고든다. 수비를 제치거나 스크린을 타는 자리(추가 이동이 생기는 자리)를 먼저 고른다
    '돌파': (s, p, reach) => driveCell(s, p, reach, false),
    '스크린 타고 돌파': (s, p, reach) => driveCell(s, p, reach, true),
    // 볼 없는 선수: 골대 쪽으로 파고들어 패스 받을 자리
    '골대 쪽 컷': (s, p, reach) => cutCell(s, p, reach),
    '골밑으로 롤': (s, p, reach) => cutCell(s, p, reach),
    // 볼 없는 선수: 수비에게서 떨어져 슛 쏘기 좋은 바깥 자리
    '밖으로 팝': (s, p, reach) => openCell(s, p, reach),
    '열린 자리로': (s, p, reach) => openCell(s, p, reach),
    '제자리': () => ({ cell: null }),
  };

  function driveCell(s, p, reach, needScreen) {
    if (p.id !== s.ball) return { cell: null, blocked: '볼 가진 선수가 아니다' };
    const now = rimDist(p);
    let best = null;
    for (const c of reach.values()) {
      const rd = rimDist(c);
      if (rd >= now - 0.2) continue;
      const kind = R.driveAt(s, p, c.q, c.r);
      const hold = at(p, c, () => R.holdInfo(s).p);
      if (hold >= ESCAPE && !kind) continue;                 // 둘러싸이는 자리는 가지 않는다
      const v = rd + 8 * hold - (kind ? 1.5 : 0) - (needScreen && kind === 'screen' ? 3 : 0);
      if (!best || v < best.v) best = { cell: c, v, kind };
    }
    if (!best) return { cell: null, blocked: '골대 쪽으로 갈 칸이 없다' };
    return { cell: best.cell, blocked: needScreen && best.kind !== 'screen' ? '스크린을 타지 못했다' : null };
  }

  function cutCell(s, p, reach) {
    const now = rimDist(p);
    let best = null;
    for (const c of reach.values()) {
      const rd = rimDist(c);
      if (rd >= now - 0.2) continue;
      const v = at(p, c, () => rd + 3 * passP(s, p) + (tight(s, p) ? 0.8 : 0) + (R.laneClear(s, p) ? 0 : 0.6));
      if (!best || v < best.v) best = { cell: c, v };
    }
    return best ? { cell: best.cell } : { cell: null, blocked: '골대 쪽으로 갈 칸이 없다' };
  }

  function openCell(s, p, reach) {
    let best = null;
    for (const c of [{ q: p.q, r: p.r }, ...reach.values()]) {
      if (rimDist(c) < 3.5) continue;
      const v = at(p, c, () => shotEV(s, p) * (1 - passP(s, p)) - (tight(s, p) ? 0.3 : 0));
      if (!best || v > best.v) best = { cell: c, v };
    }
    if (!best) return { cell: null, blocked: '바깥으로 갈 칸이 없다' };
    return { cell: best.cell.q === p.q && best.cell.r === p.r ? null : best.cell };
  }

  // "<역할> 수비의 옆|뒤": 그 수비에게 붙는 칸(스크린 자리). 옆 = 내가 오는 쪽에서 가장 가까운 칸, 뒤 = 골대 쪽 칸
  function screenGoal(s, p, target, where) {
    const d = markerOf(s, target);
    let best = null;
    for (const c of R.cells.values()) {
      if (R.hexDist(c, d) !== 1) continue;
      const occ = R.playerAt(s, c.q, c.r);
      if (occ && occ.id !== p.id) continue;
      const v = where === '뒤' ? rimDist(c) + 0.1 * R.hexDist(c, p)
        : R.hexDist(c, p) + 0.3 * Math.abs(rimDist(c) - rimDist(d)) + (R.hexDist(c, target) === 0 ? 9 : 0);
      if (!best || v < best.v) best = { q: c.q, r: c.r, v };
    }
    return best;
  }

  // 자리 말을 읽는다 → { kind: 'spot'|'at'|'move'|'screen', ... } / 모르는 말이면 null
  function parseSpot(text) {
    if (Array.isArray(text)) return text.length === 2 && R.cells.has(R.key(colToQ(text[0], text[1]), text[1])) ? { kind: 'at', at: text } : null;
    if (typeof text !== 'string') return null;
    const t = text.replace(/\s*\(.*?\)\s*$/, '');          // 끝의 (돌파 방향) 같은 풀이는 읽지 않는다
    if (MOVES[t]) return { kind: 'move', name: t };
    const m = /^(.+) 수비의 (옆|뒤)$/.exec(t);
    if (m) return { kind: 'screen', role: m[1], where: m[2] };
    if (spotCell(t, 1)) return { kind: 'spot', name: t };
    return null;
  }

  // 이번 턴 이 움직임으로 갈 칸. { id, goal, cell, blocked }
  //  goal = 가려는 자리, cell = 이번 턴에 실제로 갈 칸(없으면 null), blocked = 막힌 이유(없으면 null)
  function resolveMove(s, prog, mv) {
    const p = who(s, prog, mv['역할']);
    if (!p) return { id: null, cell: null, blocked: '역할을 정하지 못했다: ' + mv['역할'] };
    if (mv['별명']) prog.alias[mv['별명']] = p.id;
    const sp = parseSpot(mv['자리']);
    const reach = R.canMove(s, p) ? R.reachable(s, p) : new Map();
    if (sp.kind === 'move') {
      const out = MOVES[sp.name](s, p, reach);
      return { id: p.id, goal: out.cell, cell: out.cell, blocked: out.blocked || null };
    }
    let goal;
    if (sp.kind === 'at') goal = cellAt(sp.at[0], sp.at[1]);
    else if (sp.kind === 'spot') goal = spotCell(sp.name, prog.side);
    else {
      const target = who(s, prog, sp.role);
      if (!target) return { id: p.id, cell: null, blocked: '역할을 정하지 못했다: ' + sp.role };
      goal = screenGoal(s, p, target, sp.where);
      if (!goal) return { id: p.id, cell: null, blocked: '수비 옆에 설 칸이 없다' };
    }
    const d0 = R.hexDist(p, goal);
    if (d0 === 0) return { id: p.id, goal, cell: null, blocked: null };
    let best = null;
    for (const c of reach.values()) {
      const d = R.hexDist(c, goal);
      if (d >= d0) continue;
      const v = d + (p.id === s.ball ? 8 * at(p, c, () => R.holdInfo(s).p) : 0);   // 볼 가진 선수는 수비 틈으로 들어가지 않는다
      if (!best || v < best.v) best = { cell: c, v, d };
    }
    if (!best) return { id: p.id, goal, cell: null, blocked: '갈 길이 막혔다' };
    return { id: p.id, goal, cell: best.cell, blocked: null, far: best.d > 0 };
  }

  const stepOf = prog => (prog.done ? null : prog.play['단계'][prog.step]);

  // 이동 단계: 다음에 움직일 선수와 칸. 더 없으면 null (→ 이동 끝)
  //  3초 룰로 페인트존에서 나가야 하는 선수가 있으면 먼저 내보낸다.
  function nextMove(s, prog) {
    const st = stepOf(prog);
    if (!st || s.phase !== 'move' || s.turnRole !== 'O') return null;
    const out = R.mustLeave(s).find(p => R.canMove(s, p));
    if (out) {
      let best = null;
      for (const c of R.reachable(s, out).values()) {
        if (R.inPaint(c)) continue;
        const d = R.hexDist(c, out);
        if (!best || d < best.d) best = { c, d };
      }
      if (best) return { id: out.id, q: best.c.q, r: best.c.r, why: '3초 룰' };
    }
    const moves = st['움직임'] || [];
    for (let i = 0; i < moves.length; i++) {
      if (prog.turnDone[i]) continue;
      if (moves[i]['때'] === '패스 후' && !s.after) continue;     // 패스가 나간 뒤에 움직인다
      prog.turnDone[i] = true;
      const t = resolveMove(s, prog, moves[i]);
      if (t.blocked) prog.log.push({ step: prog.step, role: moves[i]['역할'], why: t.blocked });
      // 한 턴에 닿지 못한 자리는 다음 턴에 이어서 간다(그 선수에게 새 움직임이 없을 때)
      if (t.id) { if (t.far) prog.pending[t.id] = t.goal; else delete prog.pending[t.id]; }
      if (t.cell && s.movesLeft > 0) return { id: t.id, q: t.cell.q, r: t.cell.r, why: moves[i]['자리'] };
    }
    // 압박 탈출(작전에 안 적어도 늘 한다): 볼 가진 선수가 둘러싸였는데 이번 턴에 안 움직였으면 드리블로 빠져나온다
    const h = R.byId(s, s.ball);
    if (!s.after && !prog.turnDone.escape && R.canMove(s, h) && s.movesLeft > 0) {
      prog.turnDone.escape = true;
      const now = R.holdInfo(s).p;
      if (now >= 0.12) {
        let best = null;
        for (const c of R.reachable(s, h).values()) {
          const v = at(h, c, () => R.holdInfo(s).p) + 0.01 * R.hexDist(c, h);
          if (v < now - 0.05 && (!best || v < best.v)) best = { c, v };
        }
        if (best) return { id: h.id, q: best.c.q, r: best.c.r, why: '압박 탈출' };
      }
    }
    for (const id of Object.keys(prog.pending)) {
      if (prog.turnDone['p' + id]) continue;
      prog.turnDone['p' + id] = true;
      const p = R.byId(s, id), goal = prog.pending[id];
      if (id === s.ball || !R.canMove(s, p) || s.movesLeft <= 0) continue;
      let best = null;
      for (const c of R.reachable(s, p).values()) {
        const d = R.hexDist(c, goal);
        if (d < R.hexDist(p, goal) && (!best || d < best.d)) best = { c, d };
      }
      if (!best) { delete prog.pending[id]; continue; }
      if (best.d === 0) delete prog.pending[id];
      return { id, q: best.c.q, r: best.c.r, why: '이어서 이동' };
    }
    return null;
  }

  // 화면 표시용: 이번 단계의 목표 칸들(움직이지 않고 계산만)
  function targets(s, prog) {
    const st = stepOf(prog);
    if (!st) return [];
    return (st['움직임'] || []).map(mv => ({ ...resolveMove(s, prog, mv), after: mv['때'] === '패스 후' }));
  }

  // ───────── 조건 말 (만약) ─────────
  //  [정규식, (s, prog, h, 역할 선수) → 참/거짓]
  const OPEN_PASS = 0.3;
  const ESCAPE = 0.2;        // 볼을 지킬 때 뺏길 확률이 이만큼 넘으면 위험한 자리
  const CONDS = [
    [/^언제나$/, () => true],
    [/^남은 턴이 없다$/, s => R.mustShoot(s)],
    [/^골대까지 길이 비었다$/, (s, prog, h) => !R.noShot(s) && R.laneClear(s, h) && R.shotInfo(s, h).p >= 0.45],
    [/^슛 기회다$/, (s, prog, h) => !R.noShot(s) && shotEV(s, h) >= 0.85],
    [/^더 들어갈 수 있다$/, s => R.canDrive(s) && R.driveRisk(s) < 0.3],
    [/^(.+) 앞이 비었다$/, (s, prog, h, m) => m.id !== h.id && R.laneClear(s, m) && !tight(s, m) && passP(s, m) <= OPEN_PASS],
    [/^(.+)에게 패스 길이 열렸다$/, (s, prog, h, m) => m.id !== h.id && passP(s, m) <= 0.25],
    [/^(.+?)(?:이|가) 열렸다$/, (s, prog, h, m) => m.id !== h.id && !tight(s, m) && passP(s, m) <= OPEN_PASS && shotEV(s, m) >= 0.8],
    [/^(.+) 수비가 (?:도우러 나왔다|안으로 좁혔다)$/, (s, prog, h, m) => m.id !== h.id && R.hexDist(markerOf(s, m), m) >= 3 && passP(s, m) <= 0.35],
  ];
  function parseCond(text) {
    for (const [re, fn] of CONDS) {
      const m = re.exec(text);
      if (m) return { fn, role: m[1] || null };
    }
    return null;
  }
  // 하기 말 → { type, role }
  function parseDo(text) {
    if (text === '슛') return { type: 'shoot' };
    if (text === '보유') return { type: 'hold' };
    if (text === '돌파') return { type: 'drive' };
    const m = /^(.+)에게 패스$/.exec(text || '');
    return m ? { type: 'pass', role: m[1] } : null;
  }

  // 볼 처리 단계: 이번 단계의 추천 { type, to, why }. 규칙상 못 하는 것은 건너뛴다.
  function read(s, prog) {
    const h = R.byId(s, s.ball);
    // 패스를 받은 직후: 슛이 좋으면 쏘고 아니면 넘긴다
    if (s.phase === 'catch') {
      const st = stepOf(prog);
      for (const br of (st && st['받은 뒤']) || []) {
        const c = parseCond(br['조건']), d = parseDo(br['하기']);
        const m = c.role ? who(s, prog, c.role) : null;
        if ((c.role && !m) || !c.fn(s, prog, h, m)) continue;
        if (d.type === 'shoot' && R.canCatchShoot(s, h)) return { type: 'shoot', why: br['조건'] };
        if (d.type === 'pass' && R.canPassAgain(s)) { const to = who(s, prog, d.role); if (to && to.id !== h.id) return { type: 'pass', to: to.id, why: br['조건'] }; }
      }
      return R.canCatchShoot(s, h) && shotEV(s, h) >= 0.8 ? { type: 'shoot', why: '받자마자 슛' } : { type: 'hold', why: '받고 지킨다' };
    }
    if (R.mustShoot(s)) return { type: 'shoot', why: '남은 턴이 없다' };
    const st = stepOf(prog);
    if (!st) return null;
    const usable = (d, why) => {
      if (!d) return null;
      if (d.type === 'shoot') return R.noShot(s) ? null : { type: 'shoot', why };
      if (d.type === 'drive') return R.canDrive(s) ? { type: 'drive', why } : null;
      if (d.type === 'pass') { const m = who(s, prog, d.role); return m && m.id !== h.id ? { type: 'pass', to: m.id, why } : null; }
      return { type: 'hold', why };
    };
    const ball = st['볼'] || '보유';
    if (ball !== '읽기') return safe(s, usable(parseDo(ball), ball) || { type: 'hold', why: '보유' });
    for (const br of st['만약'] || []) {
      const c = parseCond(br['조건']);
      const m = c.role ? who(s, prog, c.role) : null;
      if (c.role && !m) continue;
      if (!c.fn(s, prog, h, m)) continue;
      const a = usable(parseDo(br['하기']), br['조건']);
      if (a) { if (a.type !== 'drive') prog.branch = true; return a; }
    }
    return safe(s, usable(parseDo(st['아니면'] || '보유'), '아니면') || { type: 'hold', why: '아니면' });
  }

  // 압박 탈출(작전에 안 적어도 늘 한다): 볼을 지키려는데 뺏길 위험이 크면 가장 안전한 동료에게 뺀다
  function safe(s, a) {
    if (a.type !== 'hold') return a;
    const hold = R.holdInfo(s).p;
    if (hold < ESCAPE) return a;
    let best = null;
    for (const m of offense(s)) {
      if (m.id === s.ball) continue;
      const p = passP(s, m);
      if (!best || p < best.p) best = { id: m.id, p };
    }
    if (best && best.p < hold && best.p < 0.25) return { type: 'pass', to: best.id, why: '압박 탈출' };
    // 뺄 곳도 없으면 뺏기느니 쏜다
    if (!R.noShot(s) && shotEV(s, R.byId(s, s.ball)) >= hold) return { type: 'shoot', why: '둘러싸여 슛' };
    return best && best.p < hold ? { type: 'pass', to: best.id, why: '압박 탈출' } : a;
  }

  // 추가 드리블(돌파) 중에 갈 칸: 슛이 가장 좋은 칸
  function driveMove(s) {
    const h = R.byId(s, s.ball);
    let best = null;
    for (const c of R.reachable(s, h).values()) {
      const v = at(h, c, () => shotEV(s, h));
      if (!best || v > best.v) best = { q: c.q, r: c.r, v };
    }
    return best;
  }

  // 공격 턴이 끝나 수비 턴으로 넘어갔을 때 부른다 → 다음 단계로
  function advance(prog) {
    if (prog.done) return;
    prog.step++;
    prog.turnDone = {};
    if (prog.step >= prog.play['단계'].length) prog.done = true;
  }

  // ───────── 작전 파일 검사: 모르는 말·규칙에 안 맞는 것을 모아 돌려준다 ─────────
  function check(play) {
    const err = [];
    for (const k of ['이름', '분류', '한 줄', '단계']) if (!play[k]) err.push(`'${k}' 칸이 없다`);
    if (play['쪽 기준'] && !ROLES.includes(play['쪽 기준'])) err.push(`쪽 기준: 모르는 역할 '${play['쪽 기준']}'`);
    (play['단계'] || []).forEach((st, i) => {
      const n = `${i + 1}단계`;
      const moves = st['움직임'] || [];
      if (moves.length > R.MAX_MOVES) err.push(`${n}: 한 턴에 ${R.MAX_MOVES}명까지만 움직인다(${moves.length}명)`);
      for (const mv of moves) {
        if (!knownRole(play, mv['역할'])) err.push(`${n}: 모르는 역할 '${mv['역할']}'`);
        const sp = parseSpot(mv['자리']);
        if (mv['때'] && mv['때'] !== '패스 후') err.push(`${n}: 모르는 때 '${mv['때']}' (쓸 수 있는 말: 패스 후)`);
        if (!sp) err.push(`${n}: 모르는 자리 '${mv['자리']}'`);
        else if (sp.kind === 'screen' && !knownRole(play, sp.role)) err.push(`${n}: 모르는 역할 '${sp.role}' (자리 '${mv['자리']}')`);
      }
      const doOk = (text, where) => {
        const d = parseDo(text);
        if (!d) err.push(`${n}: 모르는 볼 처리 '${text}' (${where})`);
        else if (d.type === 'pass' && !knownRole(play, d.role)) err.push(`${n}: 모르는 역할 '${d.role}' (${where})`);
      };
      const ball = st['볼'] || '보유';
      if (ball === '읽기') {
        if (!(st['만약'] || []).length) err.push(`${n}: 볼이 '읽기'인데 '만약'이 없다`);
        for (const br of st['만약'] || []) {
          const c = parseCond(br['조건'] || '');
          if (!c) err.push(`${n}: 모르는 조건 '${br['조건']}'`);
          else if (c.role && !knownRole(play, c.role)) err.push(`${n}: 모르는 역할 '${c.role}' (조건 '${br['조건']}')`);
          doOk(br['하기'], '만약');
        }
        if (st['아니면']) doOk(st['아니면'], '아니면');
      } else doOk(ball, '볼');
      for (const br of st['받은 뒤'] || []) {
        const c = parseCond(br['조건'] || '');
        if (!c) err.push(`${n}: 모르는 조건 '${br['조건']}' (받은 뒤)`);
        else if (c.role && !knownRole(play, c.role)) err.push(`${n}: 모르는 역할 '${c.role}' (받은 뒤)`);
        doOk(br['하기'], '받은 뒤');
      }
    });
    return err;
  }

  return { SPOTS, ROLES, MOVES: Object.keys(MOVES), spotCell, start, who, nextMove, targets, read, driveMove, advance, check, stepOf, markerOf };
})();

if (typeof module !== 'undefined') module.exports = Plays;

'use strict';
(() => {
  const app = document.getElementById('app');
  if (!window.supabase || !window.PYJ || String(CONFIG.SUPABASE_URL).includes('여기에')) {
    app.innerHTML = '<div class="card" style="max-width:480px;margin:60px auto"><h2>설정이 필요해요</h2><p>PyNest 의 config.js 에 Supabase 주소와 키가 들어 있어야 해요.</p></div>';
    return;
  }
  const sb = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
  const {
    esc, fmt, renderMarkup, runOnce, gradeAll, renderRun, renderGrade, judgeBadge, summarize, testsToText, textToTests, testsFromBody,
    normTests, normAnswers, answersToText, textToAnswers, gradeParts, packSubmission, unpackSubmission,
  } = window.PYJ;

  const $ = (s, el = document) => el.querySelector(s);
  const emailOf = (id) => `${id.toLowerCase()}@pyclass.site`;
  let me = null;
  let navTok = 0;
  let timers = [];
  const isAdmin = () => !!me && (me.role === 'admin' || me.staff === 'admin'); // OWNER / ADMIN (직원 역할은 staff_roles.sql)
  // 학생 등급 (student_tiers.sql): solver · listener 는 라이브 문제 X. 직원은 제한 없음
  const isStaff = () => !!me && (me.role === 'admin' || !!me.staff);
  const tierCan = (feat) => { if (isStaff()) return true; const t = (me && me.tier) || 'student'; return t === 'student'; }; // 라이브 = 실시간 문제 풀이라 STUDENT 만
  const clearTimers = () => { timers.forEach(clearInterval); timers = []; };
  const every = (fn, ms) => { timers.push(setInterval(fn, ms)); };
  let cleanups = [];
  const runCleanups = () => { const c = cleanups; cleanups = []; c.forEach((f) => { try { f(); } catch (e) { /* 무시 */ } }); };

  function toast(msg, bad = false) {
    const t = document.createElement('div');
    t.className = 'toast' + (bad ? ' bad' : '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }
  function setTheme(t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('theme', t); } catch (e) { /* 무시 */ }
    const b = $('#themeBtn');
    if (b) b.textContent = t === 'dark' ? '☀️' : '🌙';
  }
  function modal(html) {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="card modal"><button class="icon modal-x" title="닫기">✕</button>${html}</div>`;
    document.body.appendChild(bg);
    const close = () => bg.remove();
    $('.modal-x', bg).onclick = close;
    return { el: bg, close };
  }
  async function fetchAll(make) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await make(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) break;
    }
    return out;
  }

  /* ---------- 로그인 ---------- */
  function renderAuth() {
    clearTimers();
    app.innerHTML = `
      <div class="auth-wrap"><div class="card auth">
        <h1 class="logo">📡 PyNest Live</h1>
        <p class="muted center">PyNest 아이디로 로그인하세요</p>
        <form id="authForm">
          <label>ID<input type="text" id="aid" autocomplete="username" autocapitalize="none" required></label>
          <label>비밀번호<input type="password" id="apw" autocomplete="current-password" required></label>
          <div class="form-actions"><button class="primary" id="authBtn" style="width:100%">로그인</button></div>
        </form>
        <p class="muted small center">계정이 없다면 <a href="../">PyNest</a> 에서 가입 신청을 해 주세요.</p>
      </div></div>`;
    $('#authForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('#authBtn');
      btn.disabled = true;
      const { error } = await sb.auth.signInWithPassword({ email: emailOf($('#aid').value.trim()), password: $('#apw').value });
      if (error) { btn.disabled = false; return toast('ID 또는 비밀번호가 맞지 않아요', true); }
      boot();
    };
  }
  function renderStatus(pending) {
    app.innerHTML = `<div class="auth-wrap"><div class="card auth center"><h2>${pending ? '⏳ 승인 대기 중이에요' : '🚫 사용할 수 없는 계정이에요'}</h2>
      <p class="muted">${pending ? '선생님이 가입을 승인하면 쓸 수 있어요.' : '선생님께 문의해 주세요.'}</p>
      <div class="form-actions" style="justify-content:center">${pending ? '<button class="primary" id="reBtn">다시 확인</button>' : ''}<button class="ghost" id="loBtn">로그아웃</button></div></div></div>`;
    $('#loBtn').onclick = () => sb.auth.signOut();
    if (pending) $('#reBtn').onclick = boot;
  }
  function renderShell() {
    app.innerHTML = `
      <header class="top">
        <a class="brand" href="#/">📡 PyNest Live</a>
        <div class="spacer"></div>
        <a class="ghost btnlike" href="../" style="padding:6px 10px">← PyNest</a>
        ${isAdmin() ? '<a class="ghost btnlike" href="#/admin" style="padding:6px 10px">🛠 관리</a>' : ''}
        <span class="who">${esc(me.username)}${isAdmin() ? ' (선생님)' : ''}</span>
        <button class="icon" id="themeBtn" title="다크모드"></button>
        <button class="ghost" id="logoutBtn">로그아웃</button>
      </header>
      <main id="view" class="live"></main>`;
    setTheme(document.documentElement.dataset.theme || 'light');
    $('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    $('#logoutBtn').onclick = () => sb.auth.signOut();
  }

  /* ---------- 라우터 ---------- */
  async function route() {
    if (!me || me.status !== 'approved' || !$('#view')) return;
    clearTimers();
    runCleanups();
    const [a, b] = (location.hash.replace(/^#\//, '') || '').split('/');
    const v = $('#view');
    const tok = ++navTok;
    v.innerHTML = '<p class="loading">불러오는 중…</p>';
    if (!tierCan('live_problem')) { v.innerHTML = '<div class="card pad center"><h2>🔒 이용할 수 없어요</h2><p class="muted">내 등급에서는 라이브 문제를 풀 수 없어요.</p></div>'; return; }
    try {
      let r;
      if (a === 's') r = await pageSession(b);
      else if (a === 'admin' && isAdmin()) r = b ? await pageConsole(b) : await pageAdmin();
      else r = await pageHome();
      if (tok !== navTok) return;
      v.innerHTML = r[0];
      if (r[1]) r[1](v, tok);
    } catch (err) {
      console.error(err);
      if (tok === navTok) v.innerHTML = '<div class="card pad center">불러오는 중에 문제가 생겼어요. 새로고침 해보세요.<br><span class="muted small">update6.sql 을 실행했는지 확인해 주세요.</span></div>';
    }
  }

  /* ---------- 홈 ---------- */
  async function pageHome() {
    const { data, error } = await sb.from('live_sessions').select('*').order('id', { ascending: false });
    if (error) throw error;
    const live = data.filter((s) => s.is_live);
    const rest = data.filter((s) => !s.is_live);
    const liveHtml = live.length ? live.map((s) => `<div class="card" style="border-color:#dc2626">
        <div class="live-head"><span class="badge live">● 진행 중</span><h2>${esc(s.title)}</h2></div>
        <a class="primary btnlike" href="#/s/${s.id}">문제 풀러 가기 →</a></div>`).join('')
      : '<div class="card center pad"><h2>📡 지금 진행 중인 수업이 없어요</h2><p class="muted">수업 중에 선생님이 문제를 열면 여기에 입장 버튼이 나와요. 강의는 구글 미트로 들어요.</p></div>';
    const list = rest.length ? `<div class="card" style="padding:0"><div style="padding:14px 14px 4px"><b>지난 수업 문제</b></div>${rest.map((s) => `<div class="sessrow">
        <div><b>${esc(s.title)}</b> <span class="muted small">${s.started_at ? fmt(s.started_at) : fmt(s.created_at)}</span>${s.ended_at ? '' : ' <span class="badge warn">준비 중</span>'}</div>
        <a class="ghost btnlike" href="#/s/${s.id}" style="padding:6px 12px">${s.ended_at ? '문제 다시 보기' : '열기'}</a></div>`).join('')}</div>` : '';
    return [liveHtml + list];
  }

  /* ---------- 학생 : 라이브 문제 화면 ---------- */
  async function pageSession(rawId) {
    const sid = Number(rawId);
    const { data: ses, error } = await sb.from('live_sessions').select('*').eq('id', sid).maybeSingle();
    if (error) throw error;
    if (!ses) return ['<div class="card pad center">수업을 찾을 수 없어요.</div>'];
    return [`
      <section class="card live-one" id="pcol">
        <div class="live-head"><span id="liveBadge"></span><h2>${esc(ses.title)}</h2></div>
        <div class="ptabs" id="ptabs"></div>
        <div id="pview" class="live-prob"><p class="muted">선생님이 문제를 열면 여기에 나와요 ✍️</p></div>
      </section>`, (v, tok) => bindSession(v, tok, ses)];
  }

  function bindSession(v, tok, ses0) {
    let ses = ses0;
    let probs = [];
    let subs = [];
    let sel = null;
    let sig = '';
    const seen = new Set();
    let first = true;
    const drafts = new Map();
    const memo = new Map();
    const sent = new Map(); // 문제별로 마지막에 낸 답 (자동 제출 중복 방지)

    let bsig = '';
    const drawBadge = () => {
      const s = `${ses.is_live}|${ses.ended_at}`;
      if (s === bsig) return;
      bsig = s;
      $('#liveBadge', v).innerHTML = ses.is_live ? '<span class="badge live">● 진행 중</span>' : ses.ended_at ? '<span class="badge">종료됨</span>' : '<span class="badge warn">준비 중</span>';
    };

    const mySubs = (pid) => subs.filter((s) => s.problem_id === pid);
    const LPTS = {}; // 난이도 → 점수 (표가 없으면 비어 있어요)
    try { sb.from('difficulties').select('name,points').then(({ data }) => (data || []).forEach((d) => { LPTS[d.name] = d.points; }), () => {}); } catch (e) { /* 무시 */ }
    const liveWorth = (p) => (p.rank_points != null ? p.rank_points : (LPTS[p.difficulty] || 0));
    const stateOf = (pid) => { const m = mySubs(pid); return m.some((s) => s.ok) ? 'ok' : m.length ? 'bad' : ''; };

    const drawTabs = () => {
      $('#ptabs', v).innerHTML = probs.map((p, i) => `<button data-p="${p.id}" class="${p.id === sel ? 'on' : ''} ${p.status}">${esc(p.title) || `문제 ${i + 1}`}<span class="dot ${stateOf(p.id) || p.status}"></span></button>`).join('');
      v.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { sel = Number(b.dataset.p); drawTabs(); drawProblem(); }));
    };

    const drawProblem = () => {
      const p = probs.find((x) => x.id === sel);
      const pv = $('#pview', v);
      if (!p) { pv.innerHTML = '<p class="muted">선생님이 문제를 열면 여기에 나와요 ✍️</p>'; return; }
      const tests = normTests(p.tests);
      const answers = normAnswers(p.answers);
      const open = p.status === 'open';
      const showCode = tests.length > 0 || !answers.length;
      const canGrade = tests.length > 0 || answers.some((a) => a.type !== 'm');
      const d = drafts.get(p.id) || { code: '', vals: [] };
      const sample = tests.find((t) => !t.hidden);
      const ms = mySubs(p.id);
      const st = stateOf(p.id);
      pv.innerHTML = `
        <h3>${esc(p.title) || '문제'} ${open ? '<span class="badge ok">진행 중</span>' : '<span class="badge">마감</span>'}
          ${liveWorth(p) ? `<span class="badge">🏆 +${liveWorth(p)}점</span>` : ''}
          ${st === 'ok' ? '<span class="badge ok">✅ 맞았어요</span>' : st === 'bad' ? `<span class="badge bad">❌ ${ms.length}번 제출</span>` : ''}</h3>
        <div class="ex-body">${renderMarkup(p.body)}</div>
        ${showCode ? `<textarea class="code" id="cd" spellcheck="false" placeholder="여기에 코드를 쓰세요" ${open ? '' : 'readonly'}>${esc(d.code)}</textarea>
          <details class="stdin-box"><summary>⌨️ 입력값 <span class="muted small">(실행해보기용 · 한 줄에 하나씩)</span></summary>
          <textarea class="stdin" id="sin" rows="3" spellcheck="false">${esc(sample ? sample.input : '')}</textarea></details>` : ''}
        ${answers.length ? `<div class="parts">${answers.map((a, i) => `<label class="part"><span class="plabel">${esc(a.label || i + 1)}${a.type === 'm' ? ' <span class="badge">서술</span>' : ''}</span>
          <textarea class="pans code" data-i="${i}" rows="${a.type === 'm' ? 4 : Math.min(6, Math.max(1, a.value.split('\n').length))}" spellcheck="false" ${open ? '' : 'readonly'}>${esc(d.vals[i] || '')}</textarea></label>`).join('')}</div>` : ''}
        <div class="form-actions">
          ${showCode ? '<button class="ghost" id="rb">▶ 실행해보기</button>' : ''}
          ${canGrade ? '<button class="ghost" id="gb">✅ 채점하기</button>' : ''}
          <button class="solve" id="sb" ${open ? '' : 'disabled'}>${open ? '제출하기' : '마감됐어요'}</button>
        </div>
        <div class="judge-out" id="jo" ${memo.has(p.id) ? '' : 'hidden'}>${memo.get(p.id) || ''}</div>`;
      const cd = $('#cd', pv);
      if (cd && window.PYIDE) window.PYIDE.attach(cd); // 괄호 자동 닫기 · 자동 들여쓰기 · 들여쓰기 줄
      const partEls = [...pv.querySelectorAll('textarea.pans')];
      const getCode = () => (cd ? cd.value : '');
      const getVals = () => partEls.map((t) => t.value);
      const save = () => drafts.set(p.id, { code: getCode(), vals: getVals() });
      [cd, ...partEls].filter(Boolean).forEach((el) => {
        el.addEventListener('input', save);
        el.addEventListener('keydown', (ev) => {
          if (ev.key === 'Tab' && el._ide) return;
          if (ev.key === 'Tab') { ev.preventDefault(); const s0 = el.selectionStart; el.value = el.value.slice(0, s0) + '    ' + el.value.slice(el.selectionEnd); el.selectionStart = el.selectionEnd = s0 + 4; save(); }
        });
      });
      const jo = $('#jo', pv);
      const showJ = (h) => { jo.hidden = false; jo.innerHTML = h; };
      const lock = (on) => pv.querySelectorAll('#rb,#gb,#sb').forEach((b) => { b.disabled = on || (b.id === 'sb' && !open); });
      const prep = '<span class="muted">⏳ 파이썬을 준비하는 중… (처음 한 번은 몇 초 걸려요)</span>';
      const doGrade = async () => {
        const parts = answers.length ? gradeParts(answers, getVals()) : null;
        let res = null;
        if (tests.length) {
          if (!getCode().trim()) res = { status: 'WA', passed: 0, total: tests.length, cases: tests.map((t) => ({ ok: false, st: 'WA', mode: t.mode || '', hidden: !!t.hidden, input: t.input || '', expected: t.output || '', got: '', err: '' })) };
          else { showJ(prep); res = await gradeAll(getCode(), tests, (i, n) => showJ(`<span class="muted">⏳ 채점 중… ${i + 1} / ${n}</span>`)); }
        }
        return { res, parts, judge: summarize(res, parts) };
      };
      const rb = $('#rb', pv);
      if (rb) rb.onclick = async () => {
        if (!getCode().trim()) return toast('코드를 입력하세요', true);
        lock(true); showJ(prep);
        showJ(renderRun(await runOnce(getCode(), ($('#sin', pv) || { value: '' }).value.replace(/\n?$/, '\n'))));
        lock(false);
      };
      const sigNow = () => getCode() + '\u0000' + JSON.stringify(getVals());
      let graded = null;
      const submitLive = async (auto) => {
        lock(true);
        let judge = null;
        try { const g = graded && graded.sig === sigNow() ? graded.g : await doGrade(); judge = g.judge; memo.set(p.id, renderGrade(g.res, g.parts, answers, false)); showJ(memo.get(p.id)); } catch (e) { toast('채점 도구를 불러오지 못해서 채점 없이 제출해요', true); }
        const code = answers.length ? packSubmission(getCode(), answers, getVals()) : getCode();
        const { error } = await sb.from('live_submissions').insert({ problem_id: p.id, user_id: me.id, code, judge });
        lock(false);
        if (error) return toast(/closed/.test(error.message || '') ? '이미 마감된 문제예요' : '제출하지 못했어요: ' + error.message, true);
        sent.set(p.id, sigNow());
        toast(auto ? '✅ 모두 통과! 자동으로 제출했어요 🎉' : !judge ? '제출했어요!' : judge.status === 'AC' ? '제출했어요! 정답이에요 🎉' : judge.status === 'MANUAL' ? '제출했어요. 선생님이 확인해요' : `제출했어요. ${judge.passed}/${judge.total} 통과`);
        await refresh();
      };
      const gb = $('#gb', pv);
      if (gb) gb.onclick = async () => {
        if (!getCode().trim() && !getVals().some((x) => x.trim())) return toast('답을 입력하세요', true);
        lock(true);
        let g = null;
        try { g = await doGrade(); graded = { sig: sigNow(), g }; memo.set(p.id, renderGrade(g.res, g.parts, answers, !open)); showJ(memo.get(p.id)); } catch (e) { g = null; showJ(renderRun({ status: 'LOAD', err: String(e.message || e) })); }
        lock(false);
        // 자동 채점을 전부 통과(서술형 칸 없음)하면 자동으로 제출 (열려 있는 문제만, 같은 답은 다시 안 내요)
        if (g && open && g.judge.status === 'AC' && !g.judge.manual && sent.get(p.id) !== sigNow()) await submitLive(true);
      };
      $('#sb', pv).onclick = () => {
        if (!getCode().trim() && !getVals().some((x) => x.trim())) return toast('내용을 입력하세요', true);
        submitLive(false);
      };
    };

    async function refresh() {
      if (tok !== navTok) return;
      const lp = tierCan('live_problem');
      const [sr, pr, ur] = await Promise.all([
        sb.from('live_sessions').select('*').eq('id', ses.id).maybeSingle(),
        lp ? sb.from('live_problems').select('*').eq('session_id', ses.id).order('position') : Promise.resolve({}),
        lp ? sb.from('live_submissions').select('id,problem_id,ok,judge,created_at').eq('user_id', me.id).eq('session_id', ses.id) : Promise.resolve({}),
      ]);
      if (sr.data) ses = sr.data;
      if (pr.data) probs = pr.data;
      if (ur.data) subs = ur.data;
      drawBadge();
      if (!lp) { first = false; return; }
      const opened = probs.filter((p) => p.status === 'open' && !seen.has(p.id));
      probs.forEach((p) => seen.add(p.id));
      if (opened.length && !first) toast(`📣 새 문제가 열렸어요: ${opened[0].title || '문제'}`);
      const pick = opened.length ? opened[opened.length - 1].id : null;
      const s = probs.map((p) => `${p.id}:${p.status}:${p.title}:${stateOf(p.id)}`).join('|');
      const ps = probs.find((p) => p.id === sel);
      if (!ps || (pick && !first)) sel = pick || (probs.filter((p) => p.status === 'open').pop() || probs[probs.length - 1] || {}).id || null;
      if (s !== sig) {
        const prevSel = $('#pview', v).dataset.k;
        sig = s;
        drawTabs();
        const key = `${sel}:${(probs.find((p) => p.id === sel) || {}).status}:${stateOf(sel)}`;
        if (key !== prevSel) { drawProblem(); $('#pview', v).dataset.k = key; }
      }
      first = false;
    }

    const beat = async () => {
      if (isAdmin() || !ses.is_live) return;
      await sb.from('live_presence').upsert({ session_id: ses.id, user_id: me.id, last_seen: new Date().toISOString() }, { onConflict: 'session_id,user_id' });
    };
    refresh().then(beat);
    every(refresh, 4000);
    every(beat, 20000);
  }

  /* ---------- 관리자 : 수업 목록 ---------- */
  async function pageAdmin() {
    const { data, error } = await sb.from('live_sessions').select('*').order('id', { ascending: false });
    if (error) throw error;
    return [`
      <div class="card">
        <div class="live-head"><h2>🛠 라이브 문제 관리</h2><span class="spacer"></span><button class="primary" id="newS">＋ 새 수업 만들기</button></div>
        <p class="muted small" style="margin:0">수업(회차)마다 문제를 따로 만들어요. 수업을 만들고 → 문제를 올리고 → 구글 미트로 강의하면서 [수업 시작] 후 문제를 하나씩 열어요.</p>
      </div>
      <div class="card" style="padding:0">${data.length ? data.map((s) => `<div class="sessrow">
        <div>${s.is_live ? '<span class="badge live">● 진행 중</span> ' : ''}<b>${esc(s.title)}</b> <span class="muted small">${fmt(s.created_at)}</span></div>
        <div><a class="primary btnlike" href="#/admin/${s.id}" style="padding:6px 12px">관리 콘솔</a>
          <a class="ghost btnlike" href="#/s/${s.id}" style="padding:6px 12px">학생 화면</a>
          <button class="ghost" data-delS="${s.id}">🗑</button></div></div>`).join('') : '<p class="muted center pad">아직 수업이 없어요.</p>'}</div>`,
    (v) => {
      $('#newS', v).onclick = () => {
        const m = modal(`<h3>새 수업</h3><form id="f"><label>제목<input type="text" id="t" placeholder="예: 12/5 수업 · 리스트" required></label>
          <div class="form-actions"><button class="primary">만들기</button></div></form>`);
        $('#f', m.el).onsubmit = async (e) => {
          e.preventDefault();
          const { data: d, error: er } = await sb.from('live_sessions').insert({ title: $('#t', m.el).value.trim() }).select('id').single();
          if (er) return toast('만들지 못했어요 (update6.sql 실행했나요?)', true);
          m.close(); location.hash = `#/admin/${d.id}`;
        };
      };
      v.querySelectorAll('[data-delS]').forEach((b) => (b.onclick = async () => {
        if (!confirm('이 수업과 문제, 학생 제출을 모두 삭제할까요? 되돌릴 수 없어요.')) return;
        const { error: er } = await sb.from('live_sessions').delete().eq('id', Number(b.dataset.dels));
        if (er) return toast('삭제하지 못했어요', true);
        route();
      }));
    }];
  }

  /* ---------- 관리자 : 수업 콘솔 (수업 시작·종료 · 문제 · 실시간 현황) ---------- */
  const PSTAT = { draft: '초안', open: '진행 중', closed: '마감' };

  async function pageConsole(rawId) {
    const sid = Number(rawId);
    const { data: ses0, error } = await sb.from('live_sessions').select('*').eq('id', sid).maybeSingle();
    if (error) throw error;
    if (!ses0) return ['<div class="card pad center">수업을 찾을 수 없어요.</div>'];
    return [`
      <p><a href="#/admin">← 수업 목록</a></p>
      <div class="card" id="cfg"></div>
      <div class="card" id="plist"></div>
      <div class="card" id="mon"></div>`, (v, tok) => bindConsole(v, tok, ses0)];
  }

  function bindConsole(v, tok, ses0) {
    let ses = ses0;
    let probs = [];
    let subs = [];
    let pres = [];
    let names = {};
    let roster = [];
    let monSel = null;
    let allStudents = false;
    const drawn = { cfg: '', plist: '' };

    /* --- 수업 설정 --- */
    async function patchSes(o, msg) {
      const { data, error } = await sb.from('live_sessions').update(o).eq('id', ses.id).select().maybeSingle();
      if (error) { toast('저장하지 못했어요', true); return false; }
      if (data) ses = data;
      drawn.cfg = '';
      drawCfg();
      if (msg) toast(msg);
      return true;
    }
    const drawCfg = () => {
      const key = JSON.stringify([ses.title, ses.is_live, ses.ended_at]);
      if (drawn.cfg === key) return;
      drawn.cfg = key;
      $('#cfg', v).innerHTML = `
        <div class="live-head">${ses.is_live ? '<span class="badge live">● 진행 중</span>' : ses.ended_at ? '<span class="badge">종료됨</span>' : '<span class="badge warn">시작 전</span>'}<h2>${esc(ses.title)}</h2></div>
        <label>제목<input type="text" id="cT" value="${esc(ses.title)}"></label>
        <div class="form-actions">
          <button class="ghost" id="cSave">💾 저장</button>
          ${ses.is_live ? '<button class="danger-btn" id="cEnd">⏹ 수업 종료</button>' : '<button class="primary" id="cStart">🔴 수업 시작 (학생에게 열기)</button>'}
          <a class="ghost btnlike" href="#/s/${ses.id}" target="_blank" rel="noopener">학생 화면 보기 ↗</a>
        </div>
        <p class="muted small" style="margin-bottom:0">강의는 구글 미트로 하고, 여기서는 문제만 열고 닫아요. [수업 시작]을 누르면 학생 라이브 화면에 입장 버튼이 생기고 접속 중인 학생이 아래 현황에 보여요.</p>`;
      const q = (s) => $(s, $('#cfg', v));
      const patch = patchSes;
      const vals = () => ({ title: q('#cT').value.trim() || ses.title });
      q('#cSave').onclick = () => patch(vals(), '저장했어요');
      const st = q('#cStart');
      if (st) st.onclick = () => patch({ ...vals(), is_live: true, started_at: ses.started_at || new Date().toISOString(), ended_at: null }, '수업을 시작했어요. 학생들이 입장할 수 있어요');
      const en = q('#cEnd');
      if (en) en.onclick = async () => {
        if (!confirm('수업을 종료할까요? 열려 있는 문제는 마감돼요.')) return;
        await sb.from('live_problems').update({ status: 'closed' }).eq('session_id', ses.id).eq('status', 'open');
        await patch({ ...vals(), is_live: false, ended_at: new Date().toISOString() }, '수업을 종료했어요');
        refresh();
      };
    };

    /* --- 문제 목록 --- */
    const drawPlist = () => {
      const key = JSON.stringify(probs.map((p) => [p.id, p.title, p.status, p.position]));
      if (drawn.plist === key) return;
      drawn.plist = key;
      $('#plist', v).innerHTML = `
        <div class="live-head"><h2>📝 문제</h2><span class="spacer"></span>
          <button class="ghost" id="pImp">📥 PyNest 문제집에서 가져오기</button><button class="ghost" id="pJson">📂 JSON 파일로 가져오기</button><button class="primary" id="pAdd">＋ 문제 추가</button></div>
        ${probs.length ? probs.map((p, i) => `<div class="prow-admin">
          <span class="chip">${i + 1}</span><span class="t"><b>${esc(p.title) || '(제목 없음)'}</b> <span class="badge ${p.status === 'open' ? 'ok' : p.status === 'closed' ? '' : 'warn'}">${PSTAT[p.status]}</span>
            <span class="muted small">${(p.tests || []).length ? `테스트 ${p.tests.length}` : ''} ${(p.answers || []).length ? `정답칸 ${p.answers.length}` : ''}</span></span>
          ${p.status === 'open' ? `<button class="ghost" data-st="${p.id}:closed">⏹ 마감</button>` : `<button class="primary" data-st="${p.id}:open">▶ ${p.status === 'closed' ? '다시 열기' : '문제 열기'}</button>`}
          <button class="icon" data-up="${p.id}" title="위로">↑</button><button class="icon" data-down="${p.id}" title="아래로">↓</button>
          <button class="icon" data-ed="${p.id}" title="수정">✏️</button><button class="icon" data-dl="${p.id}" title="삭제">🗑</button></div>`).join('')
          : '<p class="muted">아직 문제가 없어요. 추가하거나 PyNest 문제집·JSON 파일에서 가져오세요.</p>'}`;
      const q = $('#plist', v);
      $('#pAdd', q).onclick = () => openEditor(null);
      $('#pImp', q).onclick = openImport;
      $('#pJson', q).onclick = openJsonImport;
      q.querySelectorAll('[data-st]').forEach((b) => (b.onclick = async () => {
        const [id, st] = b.dataset.st.split(':');
        const o = { status: st };
        if (st === 'open') o.opened_at = new Date().toISOString();
        const { error } = await sb.from('live_problems').update(o).eq('id', Number(id));
        if (error) return toast('바꾸지 못했어요', true);
        if (st === 'open') monSel = Number(id);
        toast(st === 'open' ? '문제를 열었어요. 학생 화면에 바로 나와요' : '마감했어요');
        refresh();
      }));
      const swap = async (id, dir) => {
        const i = probs.findIndex((p) => p.id === Number(id));
        const o = probs[i + dir];
        if (!o) return;
        await Promise.all([sb.from('live_problems').update({ position: o.position }).eq('id', probs[i].id), sb.from('live_problems').update({ position: probs[i].position }).eq('id', o.id)]);
        refresh();
      };
      q.querySelectorAll('[data-up]').forEach((b) => (b.onclick = () => swap(b.dataset.up, -1)));
      q.querySelectorAll('[data-down]').forEach((b) => (b.onclick = () => swap(b.dataset.down, 1)));
      q.querySelectorAll('[data-ed]').forEach((b) => (b.onclick = () => openEditor(probs.find((p) => p.id === Number(b.dataset.ed)))));
      q.querySelectorAll('[data-dl]').forEach((b) => (b.onclick = async () => {
        if (!confirm('이 문제와 학생 제출을 삭제할까요?')) return;
        const { error } = await sb.from('live_problems').delete().eq('id', Number(b.dataset.dl));
        if (error) return toast('삭제하지 못했어요', true);
        refresh();
      }));
    };

    const SN = { '코드': '```\n코드\n```\n', '입출력': '```io\n>>> 입력값\n출력값\n```\n', '출력': '```out\n출력 결과\n```\n', '조건 박스': '```box 조건\n○ 조건 하나\n```\n' };
    // 난이도·랭킹 점수 (v320b_live_points.sql 을 돌렸을 때만 나와요)
    let LDIFF = null;
    async function loadLiveDiffs() {
      if (LDIFF !== null) return LDIFF;
      try {
        const probe = await sb.from('live_problems').select('difficulty,rank_points').limit(1);
        const { data, error } = await sb.from('difficulties').select('name,points').order('position').order('name');
        LDIFF = probe.error || error || !data ? false : data;
      } catch (e) { LDIFF = false; }
      return LDIFF;
    }
    async function openEditor(p) {
      const ld = await loadLiveDiffs();
      const cur = p || { title: '', body: '', tests: [], answers: [], difficulty: null, rank_points: null };
      const m = modal(`<h3>${p ? '문제 수정' : '문제 추가'}</h3>
        <form id="f">
          <label>제목<input type="text" id="eT" value="${esc(cur.title)}" placeholder="예: 문제 1 · 두 수의 합" required></label>
          <label>문제 내용</label>
          <div class="snips">${Object.keys(SN).map((k) => `<button type="button" class="ghost" data-sn="${esc(k)}">${esc(k)}</button>`).join('')}</div>
          <textarea id="eB" class="code" style="min-height:180px" required>${esc(cur.body)}</textarea>
          ${ld ? `<div class="grid2"><label>난이도 (점수) <span class="muted small">— 맞히면 랭킹·티어 점수가 올라가요</span><select id="eD"><option value="">점수 없음</option>${ld.map((d) => `<option value="${esc(d.name)}" ${cur.difficulty === d.name ? 'selected' : ''}>${esc(d.name)} · ${d.points}점</option>`).join('')}</select></label>
            <label>🏆 랭킹 점수 직접 정하기 (선택)<input type="number" id="eR" min="0" placeholder="비우면 난이도 점수" value="${cur.rank_points ?? ''}"></label></div>` : ''}
          <label>미리보기</label><div id="eP" class="ex-body prev"></div>
          <label>자동 채점 테스트 (선택)</label>
          <div class="snips"><button type="button" class="ghost" id="eFrom">문제의 입출력 예시 가져오기</button></div>
          <textarea id="eTe" class="code" style="min-height:110px" spellcheck="false" placeholder="---&#10;>>> 5&#10;25&#10;--- 숨김&#10;>>> 7&#10;49">${esc(testsToText(normTests(cur.tests)))}</textarea>
          <p class="muted small" style="margin:2px 0"><b>---</b> 로 테스트를 나누고, <b>&gt;&gt;&gt;</b> 줄은 입력, 나머지는 기대 출력이에요. <b>--- 숨김</b>(학생에게 안 보임), <b>--- 포함</b> · <b>--- 숫자</b> · <b>--- 공백무시</b> 도 쓸 수 있어요.</p>
          <label>정답 칸 (선택) <span class="muted small">— 결과 예측·빈칸·객관식·서술형</span></label>
          <textarea id="eA" class="code" style="min-height:90px" spellcheck="false" placeholder="@ 실행 결과 | t&#10;3 2 8 7&#10;@ 정답 | c&#10;2,3">${esc(answersToText(normAnswers(cur.answers)))}</textarea>
          <p class="muted small" style="margin:2px 0"><b>@ 이름 | 유형</b> 줄 아래가 정답, <b>~ </b> 줄은 다른 정답. 유형: <b>t</b> 글자 그대로 · <b>c</b> 번호 · <b>k</b> 키워드(;로 여러 개) · <b>x</b> 코드 한 줄 · <b>m</b> 서술(선생님 확인)</p>
          <div class="form-actions"><button class="primary">저장</button><button type="button" class="ghost" id="eC">취소</button></div>
        </form>`);
      const q = (s) => $(s, m.el);
      const prev = () => { q('#eP').innerHTML = renderMarkup(q('#eB').value) || '<span class="muted small">(비어 있어요)</span>'; };
      prev();
      q('#eB').oninput = prev;
      q('#eC').onclick = m.close;
      q('#eFrom').onclick = () => { const t = testsFromBody(q('#eB').value); if (!t.length) return toast('본문에서 입출력 예시를 찾지 못했어요', true); q('#eTe').value = testsToText(t); };
      m.el.querySelectorAll('[data-sn]').forEach((b) => (b.onclick = () => {
        const t = q('#eB'); const s0 = t.selectionStart;
        t.value = t.value.slice(0, s0) + (s0 > 0 && t.value[s0 - 1] !== '\n' ? '\n' : '') + SN[b.dataset.sn] + t.value.slice(t.selectionEnd);
        t.focus(); prev();
      }));
      q('#f').onsubmit = async (e) => {
        e.preventDefault();
        const row = { title: q('#eT').value.trim(), body: q('#eB').value.trim(), tests: textToTests(q('#eTe').value), answers: textToAnswers(q('#eA').value) };
        if (ld) { row.difficulty = q('#eD').value || null; const rp = q('#eR').value; row.rank_points = rp === '' ? null : Number(rp); }
        const r = p ? await sb.from('live_problems').update(row).eq('id', p.id)
          : await sb.from('live_problems').insert({ ...row, session_id: ses.id, position: probs.reduce((mx, x) => Math.max(mx, x.position), 0) + 1000 });
        if (r.error) return toast('저장하지 못했어요: ' + r.error.message, true);
        m.close(); toast('저장했어요'); refresh();
      };
    }

    async function openImport() {
      const ld = await loadLiveDiffs();
      const { data: sets, error } = await sb.from('problem_sets').select('id,title,short_name').order('id');
      if (error || !sets.length) return toast('가져올 PyNest 문제집이 없어요', true);
      const m = modal(`<h3>📥 PyNest 문제집에서 가져오기</h3>
        <label>문제집<select id="iS">${sets.map((s) => `<option value="${s.id}">${esc(s.title)}</option>`).join('')}</select></label>
        <div id="iL" class="muted" style="margin-top:8px">불러오는 중…</div>
        <div class="form-actions"><button class="primary" id="iGo" disabled>선택한 문제 가져오기</button></div>`);
      let exs = [];
      const load = async () => {
        $('#iL', m.el).textContent = '불러오는 중…';
        const { data } = await sb.from('exercises').select('*').eq('set_id', Number($('#iS', m.el).value)).order('position').range(0, 999);
        exs = data || [];
        let n = 0; let e = 0;
        exs.forEach((x) => { x.no = x.difficulty === 'ELITE' ? `E${++e}` : String(++n); });
        $('#iL', m.el).innerHTML = `<div style="max-height:320px;overflow:auto;border:1px solid var(--border);border-radius:10px;padding:6px">${exs.map((x) => {
          const fl = (String(x.body).split('\n').find((l) => l.trim() && !l.startsWith('```')) || '').replace(/[`*]/g, '').slice(0, 60);
          return `<label style="display:flex;gap:8px;align-items:center;padding:3px 4px;margin:0"><input type="checkbox" data-x="${x.id}" style="width:auto"><span class="chip">${x.no}</span><span class="small">${esc(fl)}</span>${(x.tests || []).length || (x.answers || []).length ? ' <span class="chip">⚖️</span>' : ''}</label>`;
        }).join('')}</div>`;
        $('#iGo', m.el).disabled = false;
      };
      $('#iS', m.el).onchange = load;
      load();
      $('#iGo', m.el).onclick = async () => {
        const pick = [...m.el.querySelectorAll('[data-x]:checked')].map((c) => exs.find((x) => x.id === Number(c.dataset.x)));
        if (!pick.length) return toast('가져올 문제를 고르세요', true);
        const setName = (sets.find((s) => s.id === Number($('#iS', m.el).value)) || {}).short_name || '';
        let pos = probs.reduce((mx, x) => Math.max(mx, x.position), 0);
        const rows = pick.map((x) => ({ session_id: ses.id, position: (pos += 1000), title: `${setName} ${x.no}번`.trim(), body: x.body, tests: x.tests || [], answers: x.answers || [], ...(ld ? { difficulty: x.difficulty === 'ELITE' || ld.some((d) => d.name === x.difficulty) ? x.difficulty : null, rank_points: x.rank_points ?? null } : {}) }));
        const { error: er } = await sb.from('live_problems').insert(rows);
        if (er) return toast('가져오지 못했어요: ' + er.message, true);
        m.close(); toast(`${rows.length}문제를 가져왔어요 (초안 상태예요)`); refresh();
      };
    }

    // JSON 파일(pynest-problemset-v1 / pynest-live-v1)에서 라이브 문제 가져오기. 자동 채점(tests·answers)도 그대로 들어와요.
    function parseLiveJson(text) {
      let d;
      try { d = JSON.parse(text); } catch (e) { throw new Error('JSON 파일을 읽을 수 없어요 (형식 오류)'); }
      if (!d || typeof d !== 'object') throw new Error('올바른 문제 파일이 아니에요');
      if (d.format && !['pynest-problemset-v1', 'pynest-live-v1'].includes(d.format)) throw new Error('지원하지 않는 형식이에요: ' + d.format);
      const out = [];
      const add = (p) => {
        const body = String(p.body ?? '').trim();
        if (!body) throw new Error(`${out.length + 1}번째 문제의 body(문제 내용)가 비어 있어요`);
        const first = (body.split('\n').find((l) => l.trim() && !l.trim().startsWith('```')) || '').replace(/[`*]/g, '').trim();
        const rp = p.rank_points === '' || p.rank_points == null ? null : Number(p.rank_points);
        out.push({
          title: String(p.title || first || `문제 ${out.length + 1}`).slice(0, 100), body,
          difficulty: p.difficulty ? String(p.difficulty) : null, rank_points: Number.isFinite(rp) ? rp : null,
          tests: normTests(p.tests), answers: normAnswers(p.answers),
        });
      };
      (d.chapters || []).forEach((ch) => (ch.sections || []).forEach((sc) => (sc.problems || []).forEach(add)));
      (d.problems || []).forEach(add);
      (d.elite || []).forEach((p) => add({ ...p, difficulty: 'ELITE' }));
      if (!out.length) throw new Error('문제가 하나도 없어요');
      return out;
    }

    async function openJsonImport() {
      const ld = await loadLiveDiffs();
      const m = modal(`<h3>📂 JSON 파일로 문제 가져오기</h3>
        <p class="muted small" style="margin-top:0">PyNest 문제집 JSON(<b>pynest-problemset-v1</b>)이나 라이브 전용 JSON(<b>pynest-live-v1</b>)을 올리면 문제·자동 채점·난이도(점수)가 한꺼번에 들어와요.</p>
        <input type="file" id="jF" accept=".json,application/json">
        <p class="muted small" id="jInfo"></p>
        <div id="jL"></div>
        <div class="pubpick" id="jMode" hidden>
          <label class="inline"><input type="radio" name="jm" value="draft" checked> 🔒 <b>초안</b>으로 넣기 <span class="muted small">— 학생에게 안 보여요. 원할 때 [문제 열기]</span></label>
          <label class="inline"><input type="radio" name="jm" value="open" id="jOpen"> ▶ <b>바로 열기</b> <span class="muted small">— 문제가 1개일 때만 쓸 수 있어요</span></label>
        </div>
        <div class="form-actions"><button class="primary" id="jGo" disabled>선택한 문제 가져오기</button><button class="ghost" id="jC">취소</button></div>`);
      const q = (x) => $(x, m.el);
      let items = [];
      const dnorm = (x) => { if (!x || !ld) return null; const k = String(x).trim().toLowerCase(); const f = ld.find((d) => d.name.toLowerCase() === k); return f ? f.name : (k === 'elite' ? 'ELITE' : null); };
      const picked = () => [...m.el.querySelectorAll('[data-j]:checked')].map((c) => items[Number(c.dataset.j)]);
      const sync = () => {
        const n = picked().length;
        q('#jGo').disabled = !n;
        q('#jOpen').disabled = n !== 1;
        if (n !== 1 && q('#jOpen').checked) m.el.querySelector('input[name="jm"][value="draft"]').checked = true;
      };
      q('#jC').onclick = m.close;
      q('#jF').onchange = async (e) => {
        items = [];
        const f = e.target.files[0];
        q('#jL').innerHTML = ''; q('#jMode').hidden = true;
        if (!f) { q('#jInfo').textContent = ''; return sync(); }
        try {
          items = parseLiveJson(await f.text());
          const auto = items.filter((x) => x.tests.length || x.answers.some((a) => a.type !== 'm')).length;
          q('#jInfo').textContent = `✅ ${items.length}문제를 읽었어요 (자동 채점 ${auto}문제).`;
          q('#jL').innerHTML = `<div style="max-height:300px;overflow:auto;border:1px solid var(--border);border-radius:10px;padding:6px">${items.map((x, i) => `<label style="display:flex;gap:8px;align-items:center;padding:3px 4px;margin:0"><input type="checkbox" data-j="${i}" checked style="width:auto"><span class="chip">${i + 1}</span><span class="small">${esc(x.title)}</span>${x.difficulty ? `<span class="chip">${esc(x.difficulty)}</span>` : ''}${x.tests.length || x.answers.some((a) => a.type !== 'm') ? ' <span class="chip">⚖️</span>' : ''}</label>`).join('')}</div>`;
          q('#jMode').hidden = false;
          m.el.querySelectorAll('[data-j]').forEach((c) => (c.onchange = sync));
        } catch (err) { q('#jInfo').textContent = '⚠️ ' + err.message; e.target.value = ''; }
        sync();
      };
      q('#jGo').onclick = async () => {
        const pick = picked();
        if (!pick.length) return;
        const open = pick.length === 1 && q('#jOpen').checked;
        let pos = probs.reduce((mx, x) => Math.max(mx, x.position), 0);
        const rows = pick.map((x) => ({
          session_id: ses.id, position: (pos += 1000), title: x.title, body: x.body, tests: x.tests, answers: x.answers,
          status: open ? 'open' : 'draft', ...(open ? { opened_at: new Date().toISOString() } : {}),
          ...(ld ? { difficulty: dnorm(x.difficulty), rank_points: x.rank_points } : {}),
        }));
        q('#jGo').disabled = true;
        const { error: er } = await sb.from('live_problems').insert(rows);
        if (er) { q('#jGo').disabled = false; return toast('가져오지 못했어요: ' + er.message, true); }
        m.close(); toast(open ? '문제를 가져와서 바로 열었어요' : `${rows.length}문제를 초안으로 가져왔어요`); refresh();
      };
    }

    /* --- 실시간 현황 --- */
    const mm = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
    const drawMon = () => {
      const mon = $('#mon', v);
      const nonDraft = probs.filter((p) => p.status !== 'draft');
      if (!nonDraft.length) { mon.innerHTML = '<h2>📊 실시간 현황</h2><p class="muted">문제를 열면 학생별 결과가 여기에 실시간으로 보여요.</p>'; return; }
      if (!nonDraft.some((p) => p.id === monSel)) monSel = (nonDraft.filter((p) => p.status === 'open').pop() || nonDraft[nonDraft.length - 1]).id;
      const p = probs.find((x) => x.id === monSel);
      const now = Date.now();
      const online = new Set(pres.filter((r) => now - new Date(r.last_seen).getTime() < 60000).map((r) => r.user_id));
      const mine = subs.filter((s) => s.problem_id === p.id);
      const by = {};
      mine.forEach((s) => { (by[s.user_id] = by[s.user_id] || []).push(s); });
      const okL = []; const badL = [];
      Object.entries(by).forEach(([uid, l]) => {
        l.sort((a, b) => a.created_at.localeCompare(b.created_at));
        const first = l.find((s) => s.ok);
        if (first) okL.push({ uid, l, first }); else badL.push({ uid, l });
      });
      okL.sort((a, b) => a.first.created_at.localeCompare(b.first.created_at));
      badL.sort((a, b) => b.l[b.l.length - 1].created_at.localeCompare(a.l[a.l.length - 1].created_at));
      const base = allStudents ? roster.map((r) => r.id) : [...online];
      const wait = base.filter((uid) => !by[uid]);
      const nm = (uid) => esc(names[uid] || '(알 수 없음)');
      const t0 = p.opened_at ? new Date(p.opened_at).getTime() : null;
      const btn = (uid, right, cls = '') => `<button class="who ${cls}" data-u="${uid}"><span>${nm(uid)}${online.has(uid) ? ' <span class="muted small">●</span>' : ''}</span><span class="muted small">${right}</span></button>`;
      mon.innerHTML = `
        <div class="live-head"><h2>📊 실시간 현황</h2><span class="muted small">4초마다 자동 갱신</span></div>
        <div class="ptabs">${nonDraft.map((x) => `<button data-m="${x.id}" class="${x.id === p.id ? 'on' : ''} ${x.status}">${esc(x.title) || '문제'} <span class="dot ${x.status}"></span></button>`).join('')}</div>
        <div class="mon-stats"><span class="badge">접속 ${online.size}명</span><span class="badge ok">✅ 맞음 ${okL.length}</span><span class="badge bad">❌ 실패 ${badL.length}</span><span class="badge warn">⏳ 아직 ${wait.length}</span>
          <label style="margin:0;display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="mAll" style="width:auto" ${allStudents ? 'checked' : ''}> 전체 학생 기준</label></div>
        <div class="mon-cols">
          <div class="mon-col ok"><h4>✅ 맞은 사람 (${okL.length})</h4>${okL.map((r, i) => btn(r.uid, `${i + 1}등${t0 ? ' · ' + mm(new Date(r.first.created_at).getTime() - t0) : ''} · ${r.l.length}번`)).join('') || '<span class="muted small">아직 없어요</span>'}</div>
          <div class="mon-col bad"><h4>❌ 풀었지만 못 맞힌 사람 (${badL.length})</h4>${badL.map((r) => { const j = r.l[r.l.length - 1].judge; return btn(r.uid, `${j && j.total ? `${j.passed}/${j.total} · ` : ''}${r.l.length}번`); }).join('') || '<span class="muted small">없어요</span>'}</div>
          <div class="mon-col wait"><h4>⏳ 아직 안 푼 사람 (${wait.length})</h4>${wait.map((uid) => btn(uid, '')).join('') || '<span class="muted small">없어요</span>'}</div>
        </div>
        <p class="muted small" style="margin-bottom:0">● 는 지금 접속 중이에요. 이름을 누르면 제출한 코드를 볼 수 있어요.</p>`;
      mon.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { monSel = Number(b.dataset.m); drawMon(); }));
      $('#mAll', mon).onchange = (e) => { allStudents = e.target.checked; drawMon(); };
      mon.querySelectorAll('[data-u]').forEach((b) => (b.onclick = () => showSubs(b.dataset.u, p)));
    };

    async function showSubs(uid, p) {
      const { data } = await sb.from('live_submissions').select('*').eq('problem_id', p.id).eq('user_id', uid).order('id', { ascending: false });
      modal(`<h3>${esc(names[uid] || '')} · ${esc(p.title)}</h3>${(data || []).length ? data.map((s, i) => `<details ${i === 0 ? 'open' : ''}><summary>${fmt(s.created_at)} ${judgeBadge(s.judge)}${s.ok ? ' ✅' : ''}</summary><pre><code>${esc(s.code)}</code></pre></details>`).join('') : '<p class="muted">제출이 없어요.</p>'}`);
    }

    let busy = false;
    async function refresh() {
      if (tok !== navTok || busy) return;
      busy = true;
      try {
        const [sr, pr, subr, prer] = await Promise.all([
          sb.from('live_sessions').select('*').eq('id', ses.id).maybeSingle(),
          sb.from('live_problems').select('*').eq('session_id', ses.id).order('position'),
          fetchAll((a, b) => sb.from('live_submissions').select('id,problem_id,user_id,ok,judge,created_at').eq('session_id', ses.id).order('id').range(a, b)),
          sb.from('live_presence').select('*').eq('session_id', ses.id),
        ]);
        if (sr.data) ses = sr.data;
        if (pr.data) probs = pr.data;
        if (tok !== navTok) { busy = false; return; }
        subs = subr;
        pres = prer.data || [];
        if (!roster.length) {
          const { data } = await sb.from('profiles').select('id,username,role,status').eq('status', 'approved').neq('role', 'admin').order('username');
          if (tok !== navTok) { busy = false; return; }
          roster = data || [];
          let dirN = {};
          try { const { data: dd } = await sb.rpc('student_directory'); (dd || []).forEach((d) => { dirN[d.user_id] = d.name; }); } catch (e) { dirN = {}; } // 별명 (v310_ranking.sql 전이면 ID)
          roster.forEach((r) => { names[r.id] = dirN[r.id] || r.username; });
        }
        if (tok !== navTok) { busy = false; return; }
        drawCfg(); drawPlist(); drawMon();
      } catch (e) { console.error(e); }
      busy = false;
    }
    refresh();
    every(refresh, 4000);
  }

  /* ---------- 시작 ---------- */
  async function boot() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) { me = null; return renderAuth(); }
    const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (error || !data) { await sb.auth.signOut(); return renderAuth(); }
    me = data;
    me.staff = null;
    if (me.status === 'approved' && me.role !== 'admin') {
      try { const { data: r, error: re } = await sb.rpc('staff_role'); me.staff = re || !r ? null : String(r); } catch (e) { me.staff = null; }
    }
    me.tier = 'student';
    if (me.status === 'approved' && !me.staff && me.role !== 'admin') {
      try { const { data: t, error: te } = await sb.rpc('my_tier'); me.tier = te || !t ? 'student' : String(t); } catch (e) { me.tier = 'student'; }
    }
    if (me.status === 'pending') return renderStatus(true);
    if (me.status === 'rejected') return renderStatus(false);
    try { const { data: pf, error: pe } = await sb.from('prelude_funcs').select('*').order('position').order('id'); window.PYJ.setPre(pe || !pf ? [] : pf); } catch (e) { window.PYJ.setPre([]); } // 공용 함수 (공용 + 라이브만)
    renderShell();
    route();
  }
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') { me = null; renderAuth(); } });
  window.addEventListener('hashchange', route);
  boot();
})();

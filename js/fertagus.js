/* fertagus.js — separador "Fertagus": comboios Lisboa ⇄ Setúbal a partir do horário oficial
   embutido em data/fertagus.json (sem tempo real). Ver "notes" no JSON para o formato. */
(function () {
  const DATA = 'data/fertagus.json';
  const DIRS = {
    to_setubal: { label: 'Lisboa → Setúbal', from: 'Roma-Areeiro', to: 'Setúbal' },
    to_lisboa: { label: 'Setúbal → Lisboa', from: 'Setúbal', to: 'Roma-Areeiro' }
  };
  const COINA = 'Coina';
  const N_NEXT = 5;
  const NIGHT_GAP = 120; // minutos: acima disto, aviso "não há comboios até de manhã"

  let el, data, err, st;

  // Estado (lembrado em localStorage)
  function loadState() {
    const s = H.store.get('fertagus', {}) || {};
    st = { dir: DIRS[s.dir] ? s.dir : 'to_setubal', sel: s.sel || {} };
  }
  function saveState() { H.store.set('fertagus', st); }

  // Estações pela ordem do sentido escolhido
  function ordered(dir) { return dir === 'to_setubal' ? data.stations.slice() : data.stations.slice().reverse(); }
  function selFor(dir) {
    const list = ordered(dir), s = st.sel[dir] || {};
    let from = list.includes(s.from) ? s.from : DIRS[dir].from;
    if (list.indexOf(from) >= list.length - 1) from = DIRS[dir].from;
    let to = list.includes(s.to) ? s.to : DIRS[dir].to;
    if (list.indexOf(to) <= list.indexOf(from)) to = DIRS[dir].to;
    return { from, to };
  }

  // Partes de data (para H.dayType) de um dia relativo a hoje
  function partsFor(p, shift) {
    if (!shift) return p;
    const ymd = H.shiftYmd(p.ymd, shift);
    return { ymd, wd: H.weekdayOf(ymd) };
  }

  // Todas as viagens de um tipo de dia que param na estação de embarque (incl. as que só vão
  // até Coina / começam em Coina). Devolve [{dep, arr, reach, orig, term, duplo}] em minutos do
  // dia de exploração (podem passar de 1440). Se a viagem não chega à estação "Saio em",
  // arr é a hora na última paragem (term) e reach = false.
  function tripsFor(type, dir, fromIdx, toIdx) {
    const trips = (data.services[type] || {})[dir] || [];
    const out = [];
    for (const trip of trips) {
      const t = trip.t, a = t[fromIdx];
      if (!a) continue;
      const idx = t.map((x, i) => x ? i : -1).filter(i => i >= 0);
      const lastIdx = dir === 'to_setubal' ? idx[idx.length - 1] : idx[0];
      const firstIdx = dir === 'to_setubal' ? idx[0] : idx[idx.length - 1];
      if (fromIdx === lastIdx) continue; // termina aqui: não serve para embarcar
      const dep = H.toMins(a);
      const reach = !!t[toIdx] && H.toMins(t[toIdx]) > dep;
      const arr = H.toMins(reach ? t[toIdx] : t[lastIdx]);
      out.push({ dep, arr, reach, orig: data.stations[firstIdx], term: data.stations[lastIdx], duplo: !!trip.duplo });
    }
    return out.sort((x, y) => x.dep - y.dep);
  }

  // Etiquetas só para a exceção: comboios que acabam em Coina (→ Setúbal) ou, para quem
  // embarca em Coina, os que começam lá (→ Lisboa). Nada quando o comboio faz a linha toda.
  function routeTag(t, dir, from) {
    if (dir === 'to_setubal') return t.term === COINA ? '<span class="ft-tag coina">Só até Coina</span>' : '';
    return t.orig === COINA && from === COINA ? '<span class="ft-tag coina">Começa em Coina</span>' : '';
  }
  function carTag(t) {
    return t.duplo ? '<span class="ft-tag duplo">Comboio duplo</span>' : '<span class="ft-tag simples">Comboio simples</span>';
  }
  // Fichas pequenas para a lista do dia inteiro
  function chips(t, dir) {
    return (t.duplo ? '<span class="ft-chip duplo">duplo</span>' : '') +
      (dir === 'to_setubal' && t.term === COINA ? '<span class="ft-chip coina">só Coina</span>' : '');
  }
  function dayLabel(ref) {
    const base = ref.type === 'uteis' ? 'Horário de dias úteis' : 'Horário de fim de semana e feriados';
    return base + (ref.shift < 0 ? ' (de ontem, depois da meia-noite)' : ref.shift > 0 ? ' (amanhã)' : '');
  }

  // Próximas partidas: dia de exploração de ontem (comboios depois da meia-noite), hoje e amanhã.
  function upcoming(p, dir, fromIdx, toIdx) {
    const now = p.mins, res = [];
    for (const shift of [-1, 0, 1]) {
      const type = H.dayType(partsFor(p, shift));
      for (const t of tripsFor(type, dir, fromIdx, toIdx)) {
        const dep = t.dep + shift * 1440;
        if (dep - now >= -0.5) res.push({ ...t, abs: dep, shift, type });
      }
    }
    res.sort((a, b) => a.abs - b.abs);
    return res;
  }

  function stationOptions(list, chosen) {
    return list.map(s => `<option value="${H.esc(s)}"${s === chosen ? ' selected' : ''}>${H.esc(s)}</option>`).join('');
  }

  function renderControls() {
    const dir = st.dir, list = ordered(dir), { from, to } = selFor(dir);
    const fi = list.indexOf(from);
    const seg = Object.keys(DIRS).map(d =>
      `<button type="button" data-dir="${d}" aria-pressed="${d === dir}">${H.esc(DIRS[d].label)}</button>`).join('');
    // Atalho para Coina: embarcar (→ Lisboa) ou sair (→ Setúbal)
    const coinaBtn = dir === 'to_lisboa'
      ? (from !== COINA ? `<button type="button" class="ft-coina" data-coina="from">Embarcar em Coina</button>` : '')
      : (to !== COINA && fi < list.indexOf(COINA) ? `<button type="button" class="ft-coina" data-coina="to">Sair em Coina</button>` : '');
    el.querySelector('.ft-controls').innerHTML = `
      <div class="seg" role="group" aria-label="Sentido">${seg}</div>
      <label class="pick">Embarco em
        <select class="picker" data-k="from">${stationOptions(list.slice(0, -1), from)}</select></label>
      <label class="pick">Saio em
        <select class="picker" data-k="to">${stationOptions(list.slice(fi + 1), to)}</select></label>
      ${coinaBtn ? `<div class="ft-quick">${coinaBtn}</div>` : ''}`;
  }

  function renderBody() {
    const box = el.querySelector('.ft-body');
    if (err) { box.innerHTML = H.errorHtml(); return; }
    const wasOpen = !!(box.querySelector('details.full') || {}).open;
    const p = H.lisbonParts(), dir = st.dir, { from, to } = selFor(dir);
    const fromIdx = data.stations.indexOf(from), toIdx = data.stations.indexOf(to);
    const all = upcoming(p, dir, fromIdx, toIdx);
    const next = all.slice(0, N_NEXT);

    const items = next.map(t => {
      const dur = Math.round(t.arr - t.dep);
      const w = H.bigWait(t.abs - p.mins, t.dep);
      const small = (t.shift > 0 ? 'amanhã · ' : '') + w.small;
      const note = t.reach
        ? `Chega a ${H.esc(to)} às ${H.fmtTime(t.arr)} <span class="ft-nw">(viagem de ${dur} min)</span>`
        : `<b>⚠ Só vai até ${H.esc(t.term)} — não serve para ${H.esc(to)}</b>`;
      return `<li${t.reach ? '' : ' class="ft-short"'}>
        <span class="ft-when"><span class="wait">${H.esc(w.big)}</span><span class="small">${H.esc(small)}</span></span>
        <span class="ft-tags">${routeTag(t, dir, from)}${carTag(t)}</span>
        <span class="note">${note}</span></li>`;
    }).join('');

    // Comboios só de manhã: um aviso por cima da lista
    const banner = next[0] && next[0].abs - p.mins > NIGHT_GAP
      ? `<p class="banner">Não há comboios até de manhã. O primeiro é às ${H.fmtTime(next[0].dep)}.</p>` : '';

    // Horário completo do dia de exploração do próximo comboio (ou de hoje)
    const ref = next[0] || { shift: 0, type: H.dayType(p) };
    const off = ref.shift * 1440;
    const full = tripsFor(ref.type, dir, fromIdx, toIdx);
    const nextAbs = next[0] ? next[0].abs : Infinity;
    let lastH = -1, times = '', hasDuplo = false, hasCoina = false;
    for (const t of full) {
      const h = t.dep >= 1440 ? 24 : Math.floor(t.dep / 60);
      if (h !== lastH) { times += `<span class="hr">${h === 24 ? 'Depois da meia-noite' : String(h).padStart(2, '0') + 'h'}</span>`; lastH = h; }
      const abs = t.dep + off;
      const cls = abs === nextAbs ? 'nx' : (abs < p.mins - 0.5 ? 'past' : '');
      const c = chips(t, dir);
      if (t.duplo) hasDuplo = true;
      if (dir === 'to_setubal' && t.term === COINA) hasCoina = true;
      times += `<span class="${(cls + ' ft-dep').trim()}">${H.fmtTime(t.dep)}${c}</span>`;
    }
    const key = [hasDuplo ? '<span class="ft-chip duplo">duplo</span> comboio duplo (mais carruagens)' : '',
      hasCoina ? '<span class="ft-chip coina">só Coina</span> não vai além de Coina' : ''].filter(Boolean).join(' · ');

    box.innerHTML = `
      <article class="card">
        <div class="card-head"><span class="badge" style="--c:#1d4f91">FT</span>
          <div><h2>${H.esc(from)} → ${H.esc(to)}</h2>
          <div class="sub">${H.esc(dayLabel(ref))}</div></div></div>
        ${banner}
        ${items ? `<ul class="next">${items}</ul>` : `<p class="empty">Sem comboios entre estas estações.</p>`}
        <details class="full"${wasOpen ? ' open' : ''}><summary>Ver todas as partidas de hoje</summary>
          ${key ? `<p class="ft-key">${key}</p>` : ''}
          <div class="times">${times || '<span class="empty">Sem partidas.</span>'}</div></details>
        <p class="status">Horário oficial da Fertagus (sem tempo real). Em dias de greve ou horários especiais (24 e 31 de dezembro), confirme em <a href="${H.esc(data.source_url)}" target="_blank" rel="noopener">fertagus.pt</a>.</p>
      </article>`;
  }

  function load(fresh) {
    err = null;
    el.querySelector('.ft-body').innerHTML = '<p class="empty">A carregar horário…</p>';
    (fresh ? H.getJSON(DATA, 10000) : H.getLocal(DATA)).then(d => {
      if (!d || !d.stations || !d.services) throw new Error('dados');
      data = d; renderControls(); renderBody();
    }).catch(e => { err = (e && e.message) || 'erro'; renderBody(); });
  }

  function onClick(e) {
    const b = e.target.closest('button');
    if (!b || !el.contains(b)) return;
    if (b.hasAttribute('data-retry')) { load(true); return; }
    if (b.dataset.dir) { st.dir = b.dataset.dir; }
    else if (b.dataset.coina) { const s = selFor(st.dir); s[b.dataset.coina] = COINA; st.sel[st.dir] = s; }
    else return;
    saveState(); renderControls(); renderBody();
  }
  function onChange(e) {
    const k = e.target.dataset && e.target.dataset.k;
    if (!k) return;
    const s = selFor(st.dir); s[k] = e.target.value; st.sel[st.dir] = s;
    st.sel[st.dir] = selFor(st.dir); // corrige "Saio em" se ficou antes do embarque
    saveState(); renderControls(); renderBody();
  }

  Tabs.register('fertagus', {
    init(root) {
      el = root;
      loadState();
      el.innerHTML = `<p class="intro">Comboios Fertagus entre Lisboa e Setúbal. Atenção: alguns só vão até Coina.</p>
        <div class="controls ft-controls"></div><div class="ft-body"><p class="empty">A carregar horário…</p></div>`;
      el.addEventListener('click', onClick);
      el.addEventListener('change', onChange);
      load(false);
    },
    refresh() { if (el && (data || err)) renderBody(); },
    // exposto para testes
    _test: { upcoming: (d, p, dir, f, t) => { data = d; return upcoming(p, dir, d.stations.indexOf(f), d.stations.indexOf(t)); } }
  });
})();

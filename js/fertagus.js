/* fertagus.js — separador "Fertagus": comboios Lisboa ⇄ Setúbal a partir do horário oficial
   embutido em data/fertagus.json (sem tempo real). Ver "notes" no JSON para o formato. */
(function () {
  const DATA = 'data/fertagus.json';
  const DIRS = {
    to_setubal: { label: 'Lisboa → Setúbal', from: 'Roma-Areeiro', to: 'Setúbal' },
    to_lisboa: { label: 'Setúbal → Lisboa', from: 'Setúbal', to: 'Roma-Areeiro' }
  };
  const DAY_LABEL = { uteis: 'Dias úteis', sabado: 'Sábados, domingos e feriados', domingo: 'Sábados, domingos e feriados' };
  const COINA = 'Coina';
  const N_NEXT = 5;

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

  // Etiqueta curta que distingue os comboios à primeira vista: destino final (→ Setúbal)
  // ou origem (→ Lisboa, todos terminam em Roma-Areeiro).
  function routeTag(t, dir, short) {
    const name = dir === 'to_setubal' ? t.term : t.orig;
    const cls = name === COINA ? 'coina' : 'stb';
    const txt = (dir === 'to_setubal' || short) ? name : 'desde ' + name;
    return `<span class="ft-tag ${cls}">${H.esc(txt)}</span>`;
  }
  function carTag(t, short) {
    return t.duplo ? `<span class="ft-tag duplo" title="Composição dupla">${short ? 'D' : 'Duplo'}</span>`
      : (short ? '' : `<span class="ft-tag simples" title="Composição simples">Simples</span>`);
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
    return list.map(s => `<option value="${H.esc(s)}"${s === chosen ? ' selected' : ''}>${H.esc(s)}${s === COINA ? ' ★' : ''}</option>`).join('');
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
    if (err) { box.innerHTML = `<p class="status warn">Não foi possível carregar o horário da Fertagus (${H.esc(err)}).</p>`; return; }
    const wasOpen = !!(box.querySelector('details.full') || {}).open;
    const p = H.lisbonParts(), dir = st.dir, { from, to } = selFor(dir);
    const fromIdx = data.stations.indexOf(from), toIdx = data.stations.indexOf(to);
    const all = upcoming(p, dir, fromIdx, toIdx);
    const next = all.slice(0, N_NEXT);

    const items = next.map(t => {
      const dur = Math.round(t.arr - t.dep);
      const day = t.shift > 0 ? ' · amanhã' : '';
      const note = t.reach
        ? `chega a ${H.esc(to)} às ${H.fmtTime(t.arr)} · ${dur} min`
        : `<b>termina em ${H.esc(t.term)}</b> às ${H.fmtTime(t.arr)} · ${dur} min · não vai a ${H.esc(to)}`;
      return `<li${t.reach ? '' : ' class="ft-short"'}><span><span class="wait">${H.fmtWait(t.abs - p.mins)}</span>
        <span class="note">${note}</span></span>
        <span class="ft-right"><span class="time">${H.fmtTime(t.dep)}${day}</span>
        <span class="ft-tags">${routeTag(t, dir)}${carTag(t)}</span></span></li>`;
    }).join('');

    // Horário completo do dia de exploração do próximo comboio (ou de hoje)
    const ref = next[0] || { shift: 0, type: H.dayType(p) };
    const fullType = ref.type, off = ref.shift * 1440;
    const full = tripsFor(fullType, dir, fromIdx, toIdx);
    const nextAbs = next[0] ? next[0].abs : Infinity;
    let lastH = -1, times = '';
    for (const t of full) {
      const h = Math.floor(t.dep / 60) % 24;
      if (h !== lastH) { times += `<span class="hr">${String(h).padStart(2, '0')}h${t.dep >= 1440 ? ' (madrugada)' : ''}</span>`; lastH = h; }
      const abs = t.dep + off;
      const cls = abs === nextAbs ? 'nx' : (abs < p.mins - 0.5 ? 'past' : '');
      const tip = (dir === 'to_setubal' ? 'até ' + t.term : 'desde ' + t.orig) + (t.duplo ? ' · composição dupla' : '');
      times += `<span class="${(cls + ' ft-dep').trim()}" title="${H.esc(tip)}">${H.fmtTime(t.dep)}${routeTag(t, dir, true)}${carTag(t, true)}</span>`;
    }
    const fullLabel = DAY_LABEL[fullType] + (ref.shift > 0 ? ' (amanhã)' : ref.shift < 0 ? ' (dia de ontem)' : '');
    const fetched = data.fetched_at ? new Date(data.fetched_at).toLocaleDateString('pt-PT', { timeZone: H.TZ }) : '';

    box.innerHTML = `
      <div class="grid"><article class="card">
        <div class="card-head"><span class="badge" style="--c:#1d4f91">FT</span>
          <div><h2>${H.esc(from)} → ${H.esc(to)}</h2>
          <div class="sub">${H.esc(DAY_LABEL[H.dayType(p)])}</div></div></div>
        ${items ? `<ul class="next">${items}</ul>` : `<p class="empty">Sem comboios entre estas estações.</p>`}
        <details class="full"${wasOpen ? ' open' : ''}><summary>Horário completo · ${H.esc(fullLabel)} (${full.length})</summary>
          <div class="times">${times || '<span class="empty">Sem partidas.</span>'}</div>
          <p class="status">${dir === 'to_setubal' ? 'Etiqueta = destino final do comboio' : 'Etiqueta = estação de origem do comboio'} · D = composição dupla (mais carruagens).</p></details>
        <p class="status">Fonte: <a href="${H.esc(data.source_url)}" target="_blank" rel="noopener">fertagus.pt</a> — horário oficial, sem tempo real${fetched ? ` (obtido a ${H.esc(fetched)})` : ''}. Comboios depois da meia-noite contam para o dia anterior.</p>
      </article></div>`;
  }

  function onClick(e) {
    const b = e.target.closest('button');
    if (!b || !el.contains(b)) return;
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
      el.innerHTML = `<p class="intro">Comboios Fertagus entre Lisboa e Setúbal. Aparecem todos os comboios que param na estação de embarque; muitos só circulam entre Roma-Areeiro e Coina — estão assinalados.</p>
        <div class="controls ft-controls"></div><div class="ft-body"><p class="empty">A carregar horário…</p></div>`;
      el.addEventListener('click', onClick);
      el.addEventListener('change', onChange);
      H.getLocal(DATA).then(d => {
        if (!d || !d.stations || !d.services) throw new Error('dados inválidos');
        data = d; renderControls(); renderBody();
      }).catch(e => { err = e && e.message || 'erro'; renderBody(); });
    },
    refresh() { if (el && (data || err)) renderBody(); },
    // exposto para testes
    _test: { upcoming: (d, p, dir, f, t) => { data = d; return upcoming(p, dir, d.stations.indexOf(f), d.stations.indexOf(t)); } }
  });
})();

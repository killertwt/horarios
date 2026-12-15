/* bus.js — separador "Autocarros": Carris Metropolitana 3620 e 3626 entre Quinta do Conde e a Estação de Coina.
   Dois cartões: "Para a Estação de Coina" (3620_0_2 + 3626_0_2) e "Da Estação de Coina" (3620_0_1 + 3626_0_1),
   com as partidas das duas linhas juntas e ordenadas.
   Horário oficial: data/bus.json (gerado a partir da API). Tempo real: API /v2/arrivals/by_stop/<paragem>,
   sobreposto ao horário quando o browser consegue chegar à API. */
(function () {
  const API = 'https://api.carrismetropolitana.pt/v2/arrivals/by_stop/';
  const N_NEXT = 4;
  const NIGHT_GAP = 120;              // minutos: acima disto, aviso em vez de contagens de várias horas
  const LIVE_MAX_AGE = 3 * 60 * 1000; // ignora tempo real com mais de 3 min
  const MY_STOP = '150049';           // Av. da Liberdade, 35 (em frente à padaria) — a paragem do dono do site

  // Os dois cartões. A ordem dos padrões define a ordem das paragens na lista (o primeiro vem antes).
  const CARDS = [
    { key: 'toCoina', title: 'Para a Estação de Coina', pats: ['3626_0_2', '3620_0_2'], def: MY_STOP },
    { key: 'fromCoina', title: 'Da Estação de Coina', pats: ['3620_0_1', '3626_0_1'], def: '140857' }
  ];

  // ---------- Lógica pura (testável em node) ----------

  // Partidas do horário oficial numa paragem, em minutos relativos à meia-noite de "hoje" (ymd).
  // Inclui o serviço de ontem (viagens >= 24:00) e o de amanhã (para "primeiro de amanhã").
  function scheduled(data, pat, idx, ymd) {
    const out = [];
    const days = [[H.shiftYmd(ymd, -1), -1440, 'ontem'], [ymd, 0, 'hoje'], [H.shiftYmd(ymd, 1), 1440, 'amanha']];
    for (const [d, off, day] of days) {
      const cals = calsOn(data, d);
      for (const [cid, times] of pat.trips) {
        const t = times[idx];
        if (t == null || !cals.has(cid)) continue;
        out.push({ m: t + off, sched: t + off, svc: t, day });
      }
    }
    return out.sort((a, b) => a.m - b.m);
  }
  const calCache = {};
  function calsOn(data, ymd) {
    const k = data.generated_at + ymd;
    if (!calCache[k]) {
      const s = new Set();
      for (const cid in data.calendars) if (data.calendars[cid].indexOf(ymd) >= 0) s.add(cid);
      calCache[k] = s;
    }
    return calCache[k];
  }

  const bareId = id => String(id || '').replace(/^(\[[^\]]*\])+/, '');

  // Sobrepõe as chegadas em tempo real (resposta de by_stop) às partidas do horário.
  // nowMins: minutos desde a meia-noite em Lisboa; nowSec: epoch em segundos (mesmo instante).
  function overlay(list, live, pid, seq, nowMins, nowSec) {
    const items = list.map(x => Object.assign({}, x));
    if (!live) return items;
    const rel = u => nowMins + (u - nowSec) / 60;
    for (const a of live) {
      if (bareId(a.pattern_id) !== pid || +a.stop_sequence !== seq || a.scheduled_arrival_unix == null) continue;
      const s = rel(a.scheduled_arrival_unix);
      let best = null, bd = 1.5;
      for (const it of items) { const d = Math.abs(it.sched - s); if (d < bd && !it.matched) { bd = d; best = it; } }
      if (!best) { best = { m: s, sched: s, svc: null, day: 'hoje', extra: true }; items.push(best); }
      best.matched = true;
      if (a.observed_arrival_unix != null) best.gone = true;
      else if (a.estimated_arrival_unix != null) { best.m = rel(a.estimated_arrival_unix); best.live = true; }
    }
    return items.sort((a, b) => a.m - b.m);
  }

  // Próximas N partidas (ainda não passaram).
  function upcoming(items, nowMins, n) {
    return items.filter(x => !x.gone && x.m >= nowMins - 0.5).slice(0, n || N_NEXT);
  }

  // ---------- Nomes de paragens ----------

  const QC = 'Quinta do Conde – ', AZ = 'Azeitão – ', CO = 'Coina – ';
  // Nomes revistos, um a um, para todas as paragens das linhas 3620 e 3626 (chave: nome em data/bus.json).
  const NAMES = {
    'Coina (Estação) P0': 'Estação de Coina',
    'Coina (Estação) P3': 'Estação de Coina',
    'Coina (Estação) P4': 'Estação de Coina',
    'Coina (Zona Comercial)': CO + 'Zona Comercial',
    'Zona Comercial de Coina P2': CO + 'Zona Comercial',
    'Qta. Conde (EN10) Posto Abast': QC + 'EN10 (posto de abastecimento)',
    'Qta. Conde (EN10) Posto Abastecimento': QC + 'EN10 (posto de abastecimento)',
    'Estrada Nacional 10 (Parque da Vila)': QC + 'EN10 (Parque da Vila)',
    'Qta. Conde (EN10) Parque Vila': QC + 'EN10 (Parque da Vila)',
    'Qta. Conde (R Norton Matos) Parque Vila': QC + 'Rua Norton de Matos (Parque da Vila)',
    'Qta. Conde (R Norton Matos) Parque': QC + 'Rua Norton de Matos (Parque da Vila)',
    'Av.ª Cova Vidros - J Freguesia': QC + 'Av. Cova dos Vidros (Junta de Freguesia)',
    'R Vasco Gama N2657': QC + 'Rua Vasco da Gama, 2657',
    'R Vasco Gama N2621': QC + 'Rua Vasco da Gama, 2621',
    'Qta. Conde (Av Principal 26c)': QC + 'Av. Principal, 26C',
    'Qta. Conde (Av Principal 1178)': QC + 'Av. Principal, 1178',
    'Qta. Conde (Av Principal 2594)': QC + 'Av. Principal, 2594',
    'Qta. Conde (Av Liberdade 366)': QC + 'Av. da Liberdade, 366',
    'Qta. Conde (Av Liberdade) Farmácia': QC + 'Av. da Liberdade (farmácia)',
    'Qta. Conde (Av Liberdade 24)': QC + 'Av. da Liberdade, 24',
    'Qta. Conde (Av Liberdade 35)': QC + 'Av. da Liberdade, 35',
    'Qta. Conde (Av Liberdade 1229)': QC + 'Av. da Liberdade, 1229',
    'Qta. Conde (Av Liberdade 1360)': QC + 'Av. da Liberdade, 1360',
    'Qta. Conde (Av Liberdade 1659)': QC + 'Av. da Liberdade, 1659',
    'Av.ª Liberdade 1931 - Rotunda': QC + 'Av. da Liberdade, 1931 (rotunda)',
    'R Serra Arrábida - Escola': QC + 'Rua Serra da Arrábida (escola)',
    'R Serra da Arrábida 1170': QC + 'Rua Serra da Arrábida, 1170',
    'Qta. Conde (R Serra Arrábida (X) R Tejo)': QC + 'Rua Serra da Arrábida (junto à Rua Rio Tejo)',
    'R Manuel Arriaga 1389': QC + 'Rua Manuel de Arriaga, 1389',
    'R Manuel Arriaga 1378': QC + 'Rua Manuel de Arriaga, 1378',
    'R Manuel Arriaga N1447': QC + 'Rua Manuel de Arriaga, 1447',
    'Qta. Conde (R Manuel Arriaga) Mercado': QC + 'Rua Manuel de Arriaga (mercado)',
    'Qta. Conde (Av 1º Maio) Rot Sul': QC + 'Av. 1.º de Maio (rotunda sul)',
    'Qta. Conde (Av Aliados N243)': QC + 'Av. dos Aliados, 243',
    'R Rio Tejo N322': QC + 'Rua Rio Tejo, 322',
    'Qta. Conde (R Rio Tejo 544b)': QC + 'Rua Rio Tejo, 544B',
    'Av.ª Negreiros - ADQC': QC + 'Av. Negreiros (ADQC)',
    'Qta. Conde Av Negreiros (X) EN10': QC + 'Av. Negreiros (cruzamento com a EN10)',
    'Qta. Conde Av Negreiros X EN10': QC + 'Av. Negreiros (cruzamento com a EN10)',
    'Rua de Lisboa (Frente Parque do Morango)': AZ + 'Rua de Lisboa (frente ao Parque do Morango)',
    'Rua de Lisboa (Parque do Morango)': AZ + 'Rua de Lisboa (Parque do Morango)',
    'Rua de Lisboa 349': AZ + 'Rua de Lisboa, 349',
    'Rua de Lisboa 255': AZ + 'Rua de Lisboa, 255',
    'Rua de Lisboa Frente 263': AZ + 'Rua de Lisboa (frente ao n.º 263)',
    'Rua de Lisboa (Skatepark)': AZ + 'Rua de Lisboa (skate park)',
    'Rua de Lisboa (Parque Urbano)': AZ + 'Rua de Lisboa (Parque Urbano)',
    'Rua de Lisboa (Frente Parque Urbano)': AZ + 'Rua de Lisboa (frente ao Parque Urbano)',
    'Rua de Lisboa (Parque da Bacalhôa)': AZ + 'Rua de Lisboa (Parque da Bacalhôa)',
    'Rua de Lisboa (Frente Parque da Bacalhôa)': AZ + 'Rua de Lisboa (frente ao Parque da Bacalhôa)',
    'Rua de Lisboa (Posto de Combustivel)': AZ + 'Rua de Lisboa (posto de combustível)',
    'Rua de Lisboa (Cartório Notarial)': AZ + 'Rua de Lisboa (cartório notarial)',
    'Praça da República': AZ + 'Praça da República (Vila Nogueira)'
  };

  // Regras gerais, para nomes que ainda não estejam na lista acima (ex.: paragem nova na API).
  function prettify(raw) {
    let s = String(raw || '').replace(/\s+P\d+$/, '').replace(/^(.+?) \(Estação\)$/, 'Estação de $1').replace(/\s*\(X\)\s*|\s+X\s+/g, ' / ').trim();
    let loc = '';
    const q = s.match(/^Qta\.?\s+Conde\s*/i);
    if (q) { loc = QC; s = s.slice(q[0].length); }
    s = s.replace(/^\(([^()]*)\)\s*(.*)$/, (_, a, b) => b ? a + ' (' + b.toLowerCase() + ')' : a); // "(Av X) Farmácia"
    s = s.replace(/\bAv\.?ª?\s+/g, 'Av. ').replace(/\bR\s+/g, 'Rua ').replace(/\bN(\d+)/g, '$1')
      .replace(/\bPosto Abast(ecimento)?\b/i, 'posto de abastecimento').replace(/\bJ Freguesia\b/, 'Junta de Freguesia')
      .replace(/\bRot\b/, 'rotunda').replace(/\s+-\s+(.+)$/, ' ($1)')
      .replace(/ (\d+[a-z]?)$/i, (_, n) => ', ' + n.toUpperCase()).replace(/\(\s*\)/g, '').trim();
    return loc + s;
  }
  const stopName = raw => NAMES[raw] || prettify(raw);
  const fixHeadsign = h => String(h || '').replace(/^Vila Nogueira Azeitão$/, 'Vila Nogueira de Azeitão');

  // Junta duas ou mais sequências de chaves mantendo a ordem de cada uma (as comuns ficam uma vez só).
  function mergeSeq(seqs) {
    return seqs.reduce((a, b) => {
      const inB = new Set(b), out = [], seen = new Set();
      const add = k => { if (!seen.has(k)) { seen.add(k); out.push(k); } };
      let j = 0;
      for (const k of a) {
        const bi = inB.has(k) ? b.indexOf(k, j) : -1;
        if (bi >= 0) { for (; j < bi; j++) add(b[j]); j = bi + 1; }
        add(k);
      }
      for (; j < b.length; j++) add(b[j]);
      return out;
    }, []);
  }

  // Paragens onde se pode apanhar o autocarro num cartão: união das paragens dos padrões (menos a última),
  // agrupadas pelo nome simplificado (ex.: Estação de Coina P3 + P4 = uma entrada só).
  // Devolve [{ name, ids: [...], at: { patId: índice da paragem no padrão } }].
  function stopGroups(pats) {
    const byName = {};
    const seqs = pats.map(pat => {
      const seq = [];
      pat.stops.slice(0, -1).forEach((s, i) => {
        const name = stopName(s.name);
        const g = byName[name] || (byName[name] = { name, ids: [], at: {} });
        if (g.at[pat.id] != null) return;         // mesmo nome duas vezes no mesmo padrão: fica a primeira
        g.at[pat.id] = i;
        if (g.ids.indexOf(s.id) < 0) g.ids.push(s.id);
        seq.push(name);
      });
      return seq;
    });
    return mergeSeq(seqs).map(n => byName[n]);
  }

  // Partidas juntas dos vários padrões numa paragem (grupo), com o tempo real de cada paragem física.
  // liveByStop: stopId -> lista by_stop (ou null). Cada item ganha .pat (o padrão).
  function merged(data, pats, group, ymd, nowMins, liveByStop, nowSec) {
    let all = [];
    for (const pat of pats) {
      const idx = group.at[pat.id];
      if (idx == null) continue;
      const sid = pat.stops[idx].id;
      const items = overlay(scheduled(data, pat, idx, ymd), liveByStop(sid), pat.id, idx + 1, nowMins, nowSec);
      for (const x of items) { x.pat = pat; x.idx = idx; }
      all = all.concat(items);
    }
    return all.sort((a, b) => a.m - b.m || a.sched - b.sched || (a.pat.line < b.pat.line ? -1 : 1));
  }

  // Destino curto para quem sai de Coina: a 3626 passa pela Quinta do Conde e segue para Azeitão.
  function destFor(pat, idx) {
    const rest = pat.stops.slice(idx + 1);
    const qc = rest.some(s => /^150/.test(s.id)), az = rest.some(s => /^160/.test(s.id));
    if (qc && az) return 'para Quinta do Conde e Azeitão';
    if (az) return 'para Azeitão';
    if (qc) return 'para Quinta do Conde';
    return 'para ' + fixHeadsign(pat.headsign);
  }

  function fmtYmd(ymd) { return ymd ? ymd.slice(6, 8) + '/' + ymd.slice(4, 6) + '/' + ymd.slice(0, 4) : '?'; }

  // ---------- Estado ----------
  let data = null, root = null, cards = [];
  const live = {};            // stopId -> { at: ms, list: [...] }
  let liveState = 'pending';  // 'pending' | 'ok' | 'fail'
  let lastLiveAt = 0;

  function liveFor(stopId) {
    const l = live[stopId];
    return l && Date.now() - l.at < LIVE_MAX_AGE ? l.list : null;
  }
  function pickGroup(c) {
    const id = H.store.get('bus.stop.' + c.def.key, null);
    return c.groups.find(g => id && g.ids.indexOf(id) >= 0) || c.groups.find(g => g.ids.indexOf(c.def.def) >= 0) || c.groups[0];
  }
  const groupIds = g => g ? g.ids : [];

  // ---------- Render ----------
  function init(el) {
    if (root !== el) { root = el; root.addEventListener('click', onClick); }
    root.innerHTML = '<p class="empty">A carregar horários…</p>';
    H.getLocal('data/bus.json').then(d => {
      if (!d || !d.patterns || !d.calendars) throw new Error('dados');
      data = d;
      build();
      refresh();
    }).catch(e => {
      console.error(e);
      data = null;
      root.innerHTML = H.errorHtml();
    });
  }
  function onClick(e) {
    const b = e.target.closest && e.target.closest('button[data-retry]');
    if (b && root.contains(b)) init(root);
  }

  const lineBadge = (pat, cls) => '<span class="' + (cls || 'bus-line') + '" style="--c:' + H.esc(pat.color || '#c61d23') +
    ';--tc:' + H.esc(pat.text_color || '#fff') + '">' + H.esc(pat.line) + '</span>';

  function build() {
    root.innerHTML =
      '<p class="intro">Autocarros Carris Metropolitana 3620 e 3626 entre Quinta do Conde e a Estação de Coina.</p>' +
      '<p class="status bus-status">A procurar informação em tempo real…</p>' +
      '<div class="grid bus-grid"></div>';
    const grid = root.querySelector('.bus-grid');
    const byId = {};
    for (const p of data.patterns) byId[p.id] = p;
    cards = CARDS.map(def => {
      const pats = def.pats.map(id => byId[id]).filter(Boolean);
      if (!pats.length) return null;
      const groups = stopGroups(pats);
      const card = document.createElement('article');
      card.className = 'card bus-card';
      const opts = groups.map((g, i) => {
        const lines = [...new Set(pats.filter(p => g.at[p.id] != null).map(p => p.line))];
        const extra = (g.ids.indexOf(MY_STOP) >= 0 ? ' (a minha paragem)' : '') +
          (lines.length < pats.length ? ' · só ' + lines.join(', ') : '');
        return '<option value="' + i + '">' + H.esc(g.name + extra) + '</option>';
      }).join('');
      card.innerHTML =
        '<div class="card-head"><div><h2>' + H.esc(def.title) + '</h2><div class="sub bus-from"></div></div></div>' +
        '<label class="pick">Apanho em<select class="picker">' + opts + '</select></label>' +
        '<div class="bus-next"></div>' +
        '<details class="full"><summary>Ver todas as horas de hoje</summary><div class="bus-key"></div><div class="times"></div></details>';
      const sel = card.querySelector('select');
      const c = { def, pats, groups, card, sel, group: null, first: null };
      c.group = pickGroup(c);
      sel.value = String(groups.indexOf(c.group));
      sel.addEventListener('change', () => {
        c.group = groups[+sel.value] || groups[0];
        H.store.set('bus.stop.' + def.key, c.group.ids[0]);
        renderCard(c); renderStatus();
        fetchLive(groupIds(c.group)).then(() => { renderCard(c); renderStatus(); });
      });
      grid.appendChild(card);
      return c;
    }).filter(Boolean);
  }

  function rowHtml(c, x, nowMins) {
    const w = H.bigWait(x.m - nowMins, x.m);
    const small = (x.day === 'amanha' ? 'amanhã · ' : '') + w.small;
    const dest = c.def.key === 'fromCoina' ? '<span class="bus-dest">' + H.esc(destFor(x.pat, x.idx)) + '</span>' : '';
    let liveLine = '';
    if (x.live) {
      const delay = Math.round(x.m - x.sched);
      const how = delay >= 2 ? delay + ' min atrasado' : delay <= -2 ? (-delay) + ' min adiantado' : 'a horas';
      liveLine = '<span class="bus-rt"><span class="live">em tempo real</span> <span class="bus-was">devia passar às ' +
        H.fmtTime(x.sched) + ' · ' + how + '</span></span>';
    }
    return '<li' + (x.live ? ' class="is-live"' : '') + '><span class="bus-when"><span class="wait">' + H.esc(w.big) +
      '</span><span class="small">' + H.esc(small) + '</span></span><span class="bus-which">' + lineBadge(x.pat) + dest + '</span>' +
      liveLine + '</li>';
  }

  // Linhas de uma lista de partidas, da mais frequente para a menos frequente.
  function linesByCount(list) {
    const count = {};
    for (const x of list) count[x.pat.line] = (count[x.pat.line] || 0) + 1;
    return Object.keys(count).sort((a, b) => count[b] - count[a] || (a < b ? -1 : 1));
  }
  // A linha menos frequente (na paragem, serviço de hoje e amanhã) leva uma ficha com o número nas listas curtas.
  function minorLine(items) {
    const lines = linesByCount(items.filter(x => !x.extra));
    return lines.length > 1 ? lines[lines.length - 1] : null;
  }

  function renderCard(c) {
    const now = new Date(), p = H.lisbonParts(now), nowSec = now.getTime() / 1000;
    const g = c.group;
    c.card.querySelector('.bus-from').textContent = 'Sai de: ' + g.name;
    const items = merged(data, c.pats, g, p.ymd, p.mins, liveFor, nowSec);
    const next = upcoming(items, p.mins, N_NEXT);
    c.first = next[0] || null;
    c.chipLine = minorLine(items);
    const box = c.card.querySelector('.bus-next');
    const chip = x => x.pat.line === c.chipLine ? lineBadge(x.pat, 'bus-chip') : '';

    const ended = p.ymd > data.to;
    const endsToday = !ended && H.shiftYmd(p.ymd, 1) > data.to;
    const anyToday = next.some(x => x.day !== 'amanha');
    let html = '';
    if (ended || (endsToday && !anyToday)) {
      html = '<p class="banner bus-warn">' + (ended ? 'O horário guardado acabou a ' + fmtYmd(data.to) + '.'
        : 'O horário guardado só vai até hoje (' + fmtYmd(data.to) + ').') + ' É preciso atualizar o site.</p>';
      if (next.length) html += '<ul class="next">' + next.map(x => rowHtml(c, x, p.mins)).join('') + '</ul>';
    } else if (!next.length) {
      html = '<p class="empty">Hoje e amanhã não há autocarros nesta paragem.</p>';
    } else if (next[0].m - p.mins > NIGHT_GAP) {
      // Espera muito longa: uma frase em vez de várias contagens de horas
      const night = p.hh >= 20 || p.hh < 5;
      const first = next[0];
      html = '<p class="banner">' + (night ? 'Não há autocarros até de manhã. O primeiro é às ' : 'O próximo autocarro só passa às ') +
        H.fmtTime(first.m) + (first.pat.line === c.chipLine ? ' (linha ' + H.esc(first.pat.line) + ')' : '') + '.</p>';
      const more = next.slice(1);
      if (more.length) html += '<p class="bus-after">A seguir: ' + more.map(x => '<span class="bus-t">' + H.fmtTime(x.m) + chip(x) + '</span>').join(' · ') + '</p>';
    } else {
      // Corta a lista num intervalo grande (ex.: último da noite e depois só de manhã)
      const rows = [next[0]];
      for (let i = 1; i < next.length && next[i].m - next[i - 1].m <= NIGHT_GAP; i++) rows.push(next[i]);
      html = '<ul class="next">' + rows.map(x => rowHtml(c, x, p.mins)).join('') + '</ul>';
      if (rows.length < next.length) {
        const n = next[rows.length];
        html += '<p class="bus-after">Depois, o próximo é só às ' + H.fmtTime(n.m) + (n.day === 'amanha' ? ' de amanhã' : '') + '.</p>';
      }
    }
    box.innerHTML = html;
    c.card.querySelector('details.full').hidden = ended;
    renderFull(c, items, p.mins);
  }

  // Lista do dia: serviço de hoje (com as viagens depois da meia-noite no fim) e, no início, as viagens
  // da madrugada que vêm do serviço de ontem — só enquanto ainda não passaram.
  function renderFull(c, items, nowMins) {
    const list = items.filter(x => !x.extra && (x.day === 'hoje' || (x.day === 'ontem' && x.m >= 0 && !x.gone && x.m >= nowMins - 0.5)))
      .sort((a, b) => a.sched - b.sched || (a.pat.line < b.pat.line ? -1 : 1));
    const keyBox = c.card.querySelector('.bus-key'), timesBox = c.card.querySelector('.times');
    if (!list.length) { keyBox.innerHTML = ''; timesBox.innerHTML = '<span class="empty">Hoje não há autocarros nesta paragem.</span>'; return; }
    const lines = linesByCount(list);
    const chipLine = lines.length > 1 && lines.indexOf(c.chipLine) >= 0 ? c.chipLine : null;
    const chipPat = chipLine && list.find(x => x.pat.line === chipLine).pat;
    keyBox.innerHTML = chipLine
      ? '<p class="bus-legend">' + lineBadge(chipPat, 'bus-chip') + ' = linha ' + H.esc(chipLine) +
        (/^3626/.test(chipLine) ? ' (Coina ↔ ' + H.esc(fixHeadsign('Vila Nogueira Azeitão')) + ')' : '') +
        '. As outras horas são da ' + H.esc(lines.filter(l => l !== chipLine).join(', ')) + '.</p>'
      : '<p class="bus-legend">Hoje, nesta paragem, só passa a linha ' + H.esc(lines[0]) + '.</p>';
    const first = c.first;
    let html = '', grp = null;
    for (const x of list) {
      const gk = x.day === 'ontem' ? 'early' : x.svc >= 1440 ? 'late' : Math.floor(x.sched / 60);
      if (gk !== grp) {
        grp = gk;
        html += '<span class="hr">' + (gk === 'early' ? 'Madrugada (antes das 05h)' : gk === 'late' ? 'Depois da meia-noite' : String(gk).padStart(2, '0') + 'h') + '</span>';
      }
      const cls = x === first ? 'nx' : (x.gone || x.m < nowMins - 0.5) ? 'past' : '';
      html += '<span class="' + (cls + ' bus-t').trim() + '">' + H.fmtTime(x.sched) +
        (chipLine && x.pat.line === chipLine ? lineBadge(x.pat, 'bus-chip') : '') + '</span>';
    }
    timesBox.innerHTML = html;
  }

  function renderStatus() {
    const s = root && root.querySelector('.bus-status');
    if (!s) return;
    const at = H.fmtTime(H.lisbonParts(new Date(lastLiveAt)).mins);
    const anyLive = !!root.querySelector('.bus-card li.is-live');
    if (liveState === 'ok' && anyLive)
      s.innerHTML = '<span class="live">Tempo real:</span> as horas a verde vêm da posição dos autocarros (atualizado às ' + at + ').';
    else if (liveState === 'ok')
      s.innerHTML = '<span class="live">Tempo real ligado</span> (atualizado às ' + at + '), mas nenhum destes autocarros está ainda a caminho. As horas são as do horário oficial.';
    else if (liveState === 'fail') s.textContent = 'Sem informação em tempo real. As horas são as do horário oficial.';
    else s.textContent = 'A procurar informação em tempo real…';
  }

  async function fetchLive(stopIds) {
    const ids = [...new Set(stopIds)];
    const res = await Promise.allSettled(ids.map(id => H.getJSON(API + encodeURIComponent(id), 8000)));
    let ok = 0;
    res.forEach((r, i) => {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) { live[ids[i]] = { at: Date.now(), list: r.value }; ok++; }
    });
    if (ok) { liveState = 'ok'; lastLiveAt = Date.now(); }
    else if (!Object.keys(live).some(k => liveFor(k))) liveState = 'fail';
  }

  let fetching = false;
  function refresh() {
    if (!data || !root || !cards.length) return;
    cards.forEach(renderCard);
    renderStatus();
    if (fetching) return;
    fetching = true;
    fetchLive([].concat(...cards.map(c => groupIds(c.group))))
      .catch(() => { liveState = 'fail'; })
      .finally(() => { fetching = false; cards.forEach(renderCard); renderStatus(); });
  }

  Tabs.register('bus', {
    init, refresh,
    _core: { scheduled, overlay, upcoming, bareId, merged, stopGroups, mergeSeq, stopName, prettify, destFor, fixHeadsign, NAMES, CARDS }
  });
})();

/* bus.js — separador "Autocarros": Carris Metropolitana 3620 e 3626, nos dois sentidos.
   Horário oficial: data/bus.json (gerado a partir da API). Tempo real: API /v2/arrivals/by_stop/<paragem>,
   sobreposto ao horário quando o browser consegue chegar à API. */
(function () {
  const API = 'https://api.carrismetropolitana.pt/v2/arrivals/by_stop/';
  const N_NEXT = 4;
  const LIVE_MAX_AGE = 3 * 60 * 1000; // ignora tempo real com mais de 3 min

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

  // ---------- Estado ----------
  let data = null, root = null, cards = [];
  const live = {};            // stopId -> { at: ms, list: [...] }
  let liveState = 'pending';  // 'pending' | 'ok' | 'fail'
  let lastLiveAt = 0;

  // Paragem por defeito: Av. Liberdade 35 (Quinta do Conde, em frente aos Mistérios do Pão) no sentido de Coina;
  // no sentido contrário, a Estação de Coina (primeira paragem).
  const DEFAULT_STOP = { '3620_0_2': '150049', '3626_0_2': '150049' };

  function stopIndex(pat) {
    const id = H.store.get('bus.stop.' + pat.id, null) || DEFAULT_STOP[pat.id] || null;
    const i = pat.stops.findIndex(s => s.id === id);
    return i >= 0 && i < pat.stops.length - 1 ? i : 0;
  }

  // ---------- Render ----------
  function init(el) {
    root = el;
    root.innerHTML = '<p class="empty">A carregar horários…</p>';
    H.getLocal('data/bus.json').then(d => {
      data = d;
      build();
      refresh();
    }).catch(e => {
      console.error(e);
      root.innerHTML = '<p class="status warn">Não foi possível carregar o horário dos autocarros.</p>';
    });
  }

  function build() {
    root.innerHTML =
      '<p class="intro">Carris Metropolitana · escolhe a paragem onde apanhas o autocarro em cada sentido (fica guardada).</p>' +
      '<p class="status bus-status">A procurar tempo real…</p>' +
      '<div class="grid bus-grid"></div>';
    const grid = root.querySelector('.bus-grid');
    cards = data.patterns.map(pat => {
      const card = document.createElement('article');
      card.className = 'card bus-card';
      const opts = pat.stops.slice(0, -1).map((s, i) =>
        '<option value="' + H.esc(s.id) + '">' + (i + 1) + '. ' + H.esc(s.name) + '</option>').join('');
      card.innerHTML =
        '<div class="card-head"><span class="badge" style="--c:' + H.esc(pat.color || '#c61d23') + ';--tc:' + H.esc(pat.text_color || '#fff') + '">' +
        H.esc(pat.line) + '</span><div><h2>→ ' + H.esc(pat.headsign) + '</h2><div class="sub">' + H.esc(pat.long_name || '') + '</div></div></div>' +
        '<label class="pick">Paragem<select class="picker">' + opts + '</select></label>' +
        '<div class="bus-next"></div>' +
        '<details class="full"><summary>Horário de hoje nesta paragem</summary><div class="times"></div></details>';
      const sel = card.querySelector('select');
      const c = { pat, card, sel, idx: stopIndex(pat) };
      sel.value = pat.stops[c.idx].id;
      sel.addEventListener('change', () => {
        c.idx = Math.max(0, pat.stops.findIndex(s => s.id === sel.value));
        H.store.set('bus.stop.' + pat.id, sel.value);
        renderCard(c);
        fetchLive([pat.stops[c.idx].id]).then(() => { renderCard(c); renderStatus(); });
      });
      grid.appendChild(card);
      return c;
    });
  }

  function liveFor(stopId) {
    const l = live[stopId];
    return l && Date.now() - l.at < LIVE_MAX_AGE ? l.list : null;
  }

  function renderCard(c) {
    const now = new Date(), p = H.lisbonParts(now), nowSec = now.getTime() / 1000;
    const { pat, idx } = c;
    const stop = pat.stops[idx];
    const sched = scheduled(data, pat, idx, p.ymd);
    const items = overlay(sched, liveFor(stop.id), pat.id, idx + 1, p.mins, nowSec);
    const next = upcoming(items, p.mins, N_NEXT);
    const box = c.card.querySelector('.bus-next');

    let html = '';
    const anyToday = next.some(x => x.day !== 'amanha');
    if (!sched.length) {
      html = '<p class="empty">Sem horário disponível para estes dias (dados até ' + fmtYmd(data.to) + ').</p>';
    } else if (!anyToday) {
      html = '<p class="empty">Sem mais autocarros hoje nesta paragem.' +
        (next.length ? ' Primeiro de amanhã: <b>' + H.fmtTime(next[0].m) + '</b>.' : '') + '</p>';
    }
    if (next.length) {
      html += '<ul class="next">' + next.map(x => {
        let note = '';
        if (x.live) {
          const delay = Math.round(x.m - x.sched);
          note = 'previsto ' + H.fmtTime(x.sched) + (delay >= 2 ? ' · atraso ' + delay + ' min' : delay <= -2 ? ' · adiantado ' + (-delay) + ' min' : '');
        } else if (x.day === 'amanha') note = 'amanhã';
        return '<li><span class="wait">' + H.fmtWait(x.m - p.mins) + '</span><span class="time">' + H.fmtTime(x.m) + ' ' +
          (x.live ? '<span class="live">ao vivo</span>' : '<span class="est">horário</span>') +
          (note ? '<span class="note">' + H.esc(note) + '</span>' : '') + '</span></li>';
      }).join('') + '</ul>';
    }
    box.innerHTML = html;
    c.card.querySelector('.times').innerHTML = fullDay(sched, p.mins);
  }

  // Lista completa do dia (serviço de hoje; antes, as viagens da madrugada vindas do serviço de ontem).
  function fullDay(sched, nowMins) {
    const early = sched.filter(x => x.day === 'ontem' && x.m >= 0);
    const today = sched.filter(x => x.day === 'hoje');
    if (!early.length && !today.length) return '<span class="empty">Sem serviço hoje.</span>';
    const all = early.concat(today);
    const nx = all.find(x => x.m >= nowMins - 0.5);
    let html = '', hour = null;
    for (const x of all) {
      const h = x.day === 'ontem' ? 'ontem' : Math.floor(x.m / 60);
      if (h !== hour) {
        hour = h;
        const label = h === 'ontem' ? 'Madrugada' : h >= 24 ? String(h - 24).padStart(2, '0') + 'h · depois da meia-noite' : String(h).padStart(2, '0') + 'h';
        html += '<span class="hr">' + label + '</span>';
      }
      const cls = x === nx ? 'nx' : x.m < nowMins - 0.5 ? 'past' : '';
      html += '<span' + (cls ? ' class="' + cls + '"' : '') + '>' + H.fmtTime(x.m) + '</span>';
    }
    return html;
  }

  function fmtYmd(ymd) { return ymd ? ymd.slice(6, 8) + '/' + ymd.slice(4, 6) + '/' + ymd.slice(0, 4) : '?'; }

  function renderStatus() {
    const s = root && root.querySelector('.bus-status');
    if (!s) return;
    s.classList.toggle('warn', liveState === 'fail');
    if (liveState === 'ok') s.textContent = 'Tempo real ativo · atualizado às ' + H.fmtTime(H.lisbonParts(new Date(lastLiveAt)).mins);
    else if (liveState === 'fail') s.textContent = 'Sem tempo real aqui — a mostrar horário oficial.';
    else s.textContent = 'A procurar tempo real…';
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
    if (!data || !root) return;
    cards.forEach(renderCard);
    renderStatus();
    if (fetching) return;
    fetching = true;
    fetchLive(cards.map(c => c.pat.stops[c.idx].id))
      .catch(() => { liveState = 'fail'; })
      .finally(() => { fetching = false; cards.forEach(renderCard); renderStatus(); });
  }

  Tabs.register('bus', { init, refresh, _core: { scheduled, overlay, upcoming, bareId } });
})();

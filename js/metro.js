/* metro.js — separador "Metro": Metro de Lisboa, Linhas Amarela e Verde.
   Dados estáticos em data/metro.json (estações, códigos da API, horário, intervalos).
   Sem chave, mostra ESTIMATIVAS a partir dos intervalos oficiais (nunca apresentadas como tempo real).

   ─── TEMPO REAL (opcional) ─────────────────────────────────────────────────────────────
   A API oficial (EstadoServicoML, https://api.metrolisboa.pt:8243) exige um token OAuth
   (client_credentials, ~1 h de validade) obtido na API Store do Metro. Não há endpoint público.
   Para ativar o tempo real, preencher UMA das constantes abaixo:
     • METRO_PROXY — URL base de um proxy teu (ex.: Cloudflare Worker) que acrescenta o token
       e responde com CORS; deve aceitar os mesmos caminhos (/tempoEspera/Estacao/RA, /infoDestinos/todos).
       Recomendado: o segredo fica no proxy, não no site.
     • METRO_TOKEN — token Bearer colado à mão (expira ao fim de ~1 h; útil só para testar).
   ──────────────────────────────────────────────────────────────────────────────────────── */
(function () {
  const METRO_TOKEN = '';   // ← token Bearer (opcional, expira ~1 h)
  const METRO_PROXY = '';   // ← URL base do teu proxy com CORS (opcional, recomendado)

  const DATA = 'data/metro.json';
  const API = METRO_PROXY || 'https://api.metrolisboa.pt:8243/estadoServicoML/1.0.1';
  const RT_ON = !!(METRO_PROXY || METRO_TOKEN);
  const N_NEXT = 3;
  const STALE_S = 180;          // dados de tempo real com mais de 3 min são ignorados

  let el, data, err, st;
  let rt = { code: null, at: 0, rows: null, err: null, busy: false };
  let destinos = null;          // id_destino -> nome

  // ---------- estado ----------
  function loadState() {
    const s = H.store.get('metro', {}) || {};
    st = { line: s.line === 'verde' ? 'verde' : 'amarela', st: s.st || {} };
  }
  function saveState() { H.store.set('metro', st); }
  function lineData() { return data.linhas[st.line]; }
  function stationCode() {
    const L = lineData(), c = st.st[st.line];
    return L.estacoes.some(s => s.codigo === c) ? c : L.omissao;
  }

  // ---------- utilitários ----------
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  const fmtMin = m => Math.round(m) + ' min';

  // Dia de exploração: antes das 05:00 conta como o dia anterior (serviço até à 01:00)
  function serviceDay(p) {
    if (p.mins >= 300) return { p, sm: p.mins };
    const ymd = H.shiftYmd(p.ymd, -1);
    return { p: { ymd, wd: H.weekdayOf(ymd) }, sm: p.mins + 1440 };
  }
  function bandsFor(L, p) {
    return L.intervalos[H.dayType(p) === 'uteis' ? 'uteis' : 'fds'];
  }
  function headwayAt(bands, sm) {
    for (const b of bands) if (sm >= H.toMins(b.de) && sm < H.toMins(b.ate)) return b;
    return bands[bands.length - 1];
  }

  // Partidas teóricas de um terminal: 06:30 + intervalos sucessivos até à 01:00
  function departures(bands) {
    const out = [], end = H.toMins(data.horario.fecha) + 1440;
    let t = H.toMins(data.horario.abre);
    while (t <= end + 0.01) { out.push(t); t += headwayAt(bands, t).min; }
    return out;
  }

  // Direções da estação escolhida: 'fim' = para o último da lista, 'ini' = para o primeiro
  function directions(L, idx) {
    const S = L.estacoes, first = S[0], last = S[S.length - 1];
    return [
      { key: 'fim', to: last.nome, terminal: idx === S.length - 1, offset: S[idx].min - first.min },
      { key: 'ini', to: first.nome, terminal: idx === 0, offset: last.min - S[idx].min }
    ];
  }

  // ---------- tempo real ----------
  async function apiGet(path) {
    const url = API.replace(/\/$/, '') + path;
    const headers = { accept: 'application/json' };
    if (METRO_TOKEN) headers.Authorization = 'Bearer ' + METRO_TOKEN;
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(url, { headers, signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (String(j.codigo) !== '200' || !Array.isArray(j.resposta)) throw new Error(typeof j.resposta === 'string' ? j.resposta : 'resposta inválida');
      return j.resposta;
    } finally { clearTimeout(t); }
  }
  async function fetchRealtime(code) {
    if (!RT_ON || rt.busy) return;
    rt.busy = true;
    try {
      if (!destinos) {
        const d = await apiGet('/infoDestinos/todos');
        destinos = {};
        for (const x of d) destinos[String(x.id_destino)] = x.nome_destino;
      }
      const rows = await apiGet('/tempoEspera/Estacao/' + encodeURIComponent(code));
      rt = { code, at: Date.now(), rows, err: null, busy: false };
    } catch (e) {
      rt = { code, at: Date.now(), rows: null, err: e.name === 'AbortError' ? 'sem resposta' : (e.message || 'erro'), busy: false };
    }
    render();
  }
  // "YYYYMMDDhhmmss" (hora de Lisboa) -> idade em segundos face a agora
  function ageSeconds(hora, p) {
    const s = String(hora || '');
    if (s.length < 14) return Infinity;
    const ymd = s.slice(0, 8), secs = (+s.slice(8, 10)) * 3600 + (+s.slice(10, 12)) * 60 + (+s.slice(12, 14));
    const nowSecs = p.hh * 3600 + p.mm * 60 + p.ss;
    if (ymd === p.ymd) return nowSecs - secs;
    if (ymd === H.shiftYmd(p.ymd, -1)) return nowSecs + 86400 - secs;
    return Infinity;
  }
  // Agrupa as chegadas em tempo real por direção. Devolve { fim:[min], ini:[min] } ou null.
  function realtimeFor(L, idx, p) {
    if (!rt.rows || rt.code !== L.estacoes[idx].codigo) return null;
    const pos = {};
    L.estacoes.forEach((s, i) => { pos[norm(s.nome)] = i; });
    const out = { fim: [], ini: [] };
    let fresh = false;
    for (const r of rt.rows) {
      const name = destinos && destinos[String(r.destino)];
      const di = name != null ? pos[norm(name)] : undefined;
      if (di === undefined || di === idx) continue;        // outra linha (ex.: Campo Grande) ou destino desconhecido
      const age = ageSeconds(r.hora, p);
      if (!(age < STALE_S && age > -60)) continue;
      fresh = true;
      const dir = di > idx ? 'fim' : 'ini';
      for (const k of ['tempoChegada1', 'tempoChegada2', 'tempoChegada3']) {
        const v = r[k];
        if (typeof v !== 'number' || v < 0) continue;
        const w = (v - Math.max(0, age)) / 60;
        if (w > -0.5) out[dir].push({ wait: Math.max(0, w), dest: name });
      }
    }
    if (!fresh) return null;
    out.fim.sort((a, b) => a.wait - b.wait); out.ini.sort((a, b) => a.wait - b.wait);
    return out;
  }

  // ---------- render ----------
  function renderControls() {
    const seg = Object.keys(data.linhas).map(k => {
      const L = data.linhas[k];
      return `<button type="button" data-line="${k}" aria-pressed="${k === st.line}"><span class="mt-dot" style="--c:${H.esc(L.cor)}"></span>${H.esc(L.nome)}</button>`;
    }).join('');
    const L = lineData(), code = stationCode();
    const opts = L.estacoes.map(s => `<option value="${H.esc(s.codigo)}"${s.codigo === code ? ' selected' : ''}>${H.esc(s.nome)}</option>`).join('');
    el.querySelector('.mt-controls').innerHTML = `
      <div class="mt-seg-wrap"><div class="seg" role="group" aria-label="Linha">${seg}</div></div>
      <label class="pick">Estação<select class="picker mt-station">${opts}</select></label>`;
    el.querySelectorAll('[data-line]').forEach(b => b.addEventListener('click', () => {
      if (st.line === b.dataset.line) return;
      st.line = b.dataset.line; saveState(); renderControls(); render(); refreshRT();
    }));
    el.querySelector('.mt-station').addEventListener('change', e => {
      st.st[st.line] = e.target.value; saveState(); render(); refreshRT();
    });
  }

  function cardHtml(L, d, est, live, sm, bands, lastTrain) {
    const hw = headwayAt(bands, sm);
    const head = `<div class="card-head"><span class="badge" style="--c:${H.esc(L.cor)};--tc:${H.esc(L.texto)}">${H.esc(L.nome)}</span>
      <div><h2>→ ${H.esc(d.to)}</h2><div class="sub">${d.terminal ? 'estação terminal' : 'a cada ~' + fmtMin(hw.min)}</div></div></div>`;
    if (d.terminal) return `<article class="card">${head}<p class="empty">Esta é a estação terminal — não há comboios neste sentido.</p></article>`;
    let items = '';
    if (live && live.length) {
      items = live.slice(0, N_NEXT).map(x => `<li><span class="wait">${H.esc(H.fmtWait(x.wait))}</span>
        <span class="time">~${H.esc(H.fmtTime(H.lisbonParts().mins + x.wait))}<span class="note">${norm(x.dest) !== norm(d.to) ? 'até ' + H.esc(x.dest) + ' · ' : ''}<span class="live">tempo real</span></span></span></li>`).join('');
    } else if (est.length) {
      items = est.slice(0, N_NEXT).map(t => `<li><span class="wait">${t - sm < 0.75 ? 'agora' : '~' + H.esc(H.fmtWait(t - sm))}</span>
        <span class="time">~${H.esc(H.fmtTime(t))}<span class="note est">estimativa</span></span></li>`).join('');
    }
    let foot = '';
    if (!live && est.length && est.length < N_NEXT) foot = `<p class="status">Último comboio deste sentido por volta das ${H.esc(H.fmtTime(lastTrain))} (estimativa).</p>`;
    if (!items) return `<article class="card">${head}<p class="empty">Já não há comboios neste sentido hoje.</p></article>`;
    return `<article class="card">${head}<ul class="next">${items}</ul>${foot}</article>`;
  }

  function bandsTable(L, bands, sm) {
    const rows = bands.map(b => {
      const on = sm >= H.toMins(b.de) && sm < H.toMins(b.ate);
      return `<tr${on ? ' class="on"' : ''}><td>${H.esc(b.de)}–${H.esc(H.fmtTime(H.toMins(b.ate)))}</td><td>~${H.esc(String(Math.round(b.min * 10) / 10).replace('.', ','))} min</td><td>${b.fonte === 'oficial' ? 'oficial' : 'aprox.'}</td></tr>`;
    }).join('');
    return `<details class="full"><summary>Intervalos de hoje — Linha ${H.esc(L.nome)}</summary>
      <table class="mt-hw"><thead><tr><th>Período</th><th>Intervalo</th><th>Fonte</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="status">${H.esc(data.horario.nota)} “Oficial” = tabela de horários e frequências do Metro; “aprox.” = estimativa a partir de outras fontes. ${H.esc(data.circular)}</p></details>`;
  }

  function render() {
    if (!el) return;
    const box = el.querySelector('.mt-body');
    if (err) { box.innerHTML = `<p class="status warn">Não foi possível carregar os dados do Metro (${H.esc(err)}).</p>`; return; }
    if (!data) return;
    const L = lineData(), code = stationCode();
    const idx = L.estacoes.findIndex(s => s.codigo === code);
    const now = H.lisbonParts();
    const { p: dayP, sm } = serviceDay(now);
    const bands = bandsFor(L, dayP);
    const deps = departures(bands);
    const dirs = directions(L, idx);
    const live = RT_ON ? realtimeFor(L, idx, now) : null;

    // Fechado? (depois do último comboio na estação e antes das 06:30)
    const lastAny = Math.max(...dirs.filter(d => !d.terminal).map(d => deps[deps.length - 1] + d.offset));
    const closed = !live && (sm > lastAny + 1 || sm < H.toMins(data.horario.abre));

    let status;
    if (closed) {
      status = `<p class="status warn">Metro fechado — abre às ${H.esc(data.horario.abre)}.</p>`;
    } else if (live) {
      const age = Math.round((Date.now() - rt.at) / 1000);
      status = `<p class="status"><span class="live">Tempo real</span> — API do Metro de Lisboa (atualizado há ${age} s).</p>`;
    } else if (RT_ON && rt.err) {
      status = `<p class="status warn">Tempo real indisponível (${H.esc(rt.err)}) — a mostrar <span class="est">estimativas</span> com base nos intervalos.</p>`;
    } else {
      const hw = headwayAt(bands, sm);
      status = `<p class="status"><span class="est">Estimativa</span> — sem tempo real (a API do Metro exige chave). Comboios a cada ~${fmtMin(hw.min)} nesta altura${hw.fonte === 'oficial' ? ' (intervalo oficial)' : ' (intervalo aproximado)'}; as horas exatas podem diferir alguns minutos.</p>`;
    }

    let cards;
    if (closed) {
      cards = dirs.map(d => `<article class="card"><div class="card-head"><span class="badge" style="--c:${H.esc(L.cor)};--tc:${H.esc(L.texto)}">${H.esc(L.nome)}</span><div><h2>→ ${H.esc(d.to)}</h2></div></div>
        <p class="empty">${d.terminal ? 'Estação terminal.' : 'Metro fechado — abre às ' + H.esc(data.horario.abre) + '.'}</p></article>`).join('');
    } else {
      cards = dirs.map(d => {
        const est = deps.map(t => t + d.offset).filter(t => t >= sm - 0.25);
        return cardHtml(L, d, est, live ? live[d.key] : null, sm, bands, deps[deps.length - 1] + d.offset);
      }).join('');
    }
    box.innerHTML = `${status}<div class="grid mt-grid">${cards}</div>${bandsTable(L, bands, sm)}`;
  }

  function refreshRT() {
    if (!RT_ON || !data) return;
    fetchRealtime(stationCode());
  }

  Tabs.register('metro', {
    init(root) {
      el = root;
      loadState();
      el.innerHTML = `<p class="intro">Metro de Lisboa — próximos comboios na estação escolhida.</p>
        <div class="controls mt-controls"></div><div class="mt-body"><p class="empty">A carregar…</p></div>`;
      H.getLocal(DATA).then(d => {
        data = d; renderControls(); render(); refreshRT();
      }).catch(e => { err = e.message || String(e); render(); });
    },
    refresh() { render(); refreshRT(); }
  });
})();

/* metro.js — separador "Metro": Metro de Lisboa, Linhas Amarela e Verde.
   Dados estáticos em data/metro.json (estações, códigos da API, horário, intervalos oficiais).
   Sem tempo real, NÃO inventa horas: mostra só "de quanto em quanto tempo passa" (intervalo
   oficial arredondado) e a espera média. Contagens decrescentes só com tempo real ativo.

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

  // ---------- estado (chave 'metro' compatível com versões anteriores) ----------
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
  // "HH:MM" de fecho -> minutos do dia de exploração (horas da madrugada contam como +24h)
  const closeMins = t => { const m = H.toMins(t); return m < 300 ? m + 1440 : m; };
  // "à 01:00" / "às 03:00"; "da 01:00" / "das 03:00"
  const isOne = t => { const h = Math.floor(H.toMins(t) / 60) % 24; return h === 1 || h === 0; };
  const aHora = t => (isOne(t) ? 'à ' : 'às ') + H.fmtTime(H.toMins(t));
  const deHora = t => (isOne(t) ? 'da ' : 'das ') + H.fmtTime(H.toMins(t));
  const every = m => Math.max(1, Math.round(m));           // intervalo -> minutos inteiros
  const avgWait = m => Math.max(1, Math.round(m / 2));     // espera média ≈ metade do intervalo

  // Dia de exploração: antes das 05:00 conta como o dia anterior (serviço até à 01:00)
  function serviceDay(p) {
    if (p.mins >= 300) return { p, sm: p.mins };
    const ymd = H.shiftYmd(p.ymd, -1);
    return { p: { ymd, wd: H.weekdayOf(ymd) }, sm: p.mins + 1440 };
  }
  function bandsFor(L, p) {
    return L.intervalos[H.dayType(p) === 'uteis' ? 'uteis' : 'fds'];
  }
  function bandAt(bands, sm) {
    for (const b of bands) if (sm >= H.toMins(b.de) && sm < H.toMins(b.ate)) return b;
    return sm < H.toMins(bands[0].de) ? bands[0] : bands[bands.length - 1];
  }
  // Índice da primeira estação do troço norte (Amarela: Quinta das Conchas), ou -1
  function northIdx(L) {
    return L.norte_desde ? L.estacoes.findIndex(s => s.codigo === L.norte_desde) : -1;
  }

  // Intervalo para uma direção na estação idx. Devolve { min, note }.
  // dir 'fim' = para o último da lista (Odivelas / Cais do Sodré), 'ini' = para o primeiro.
  function headwayFor(L, b, idx, dir) {
    const ni = northIdx(L);
    if (!b.norte || ni < 1) return { min: b.min, note: '' };
    const turn = L.estacoes[ni - 1].nome;               // onde metade dos metros acaba (Campo Grande)
    if (idx >= ni || (idx === ni - 1 && dir === 'fim'))
      return { min: b.norte, note: `Metade dos metros fica em ${turn}.` };
    if (dir === 'fim') return { min: b.min, note: `Metade dos metros só vai até ${turn}.` };
    return { min: b.min, note: '' };
  }

  // Horário do dia de exploração (com dias especiais, ex.: passagem de ano)
  function hoursFor(ymd) {
    const x = (data.especiais || {})[ymd] || {};
    return { abre: x.abre || data.horario.abre, fecha: x.fecha || data.horario.fecha, nota: x.nota || '' };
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
      console.warn('Metro: tempo real indisponível', e);   // detalhe técnico só na consola
      rt = { code, at: Date.now(), rows: null, err: true, busy: false };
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
  // Agrupa as chegadas em tempo real por direção. Devolve { fim:[...], ini:[...] } ou null.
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
      <div class="mt-seg-wrap"><span class="mt-lbl" id="mt-line-lbl">A minha linha</span>
        <div class="seg" role="group" aria-labelledby="mt-line-lbl">${seg}</div></div>
      <label class="pick">A minha estação<select class="picker mt-station">${opts}</select></label>`;
    el.querySelectorAll('[data-line]').forEach(b => b.addEventListener('click', () => {
      if (st.line === b.dataset.line) return;
      st.line = b.dataset.line; saveState(); renderControls(); render(); refreshRT();
    }));
    el.querySelector('.mt-station').addEventListener('change', e => {
      st.st[st.line] = e.target.value; saveState(); render(); refreshRT();
    });
  }

  function cardHead(L, to) {
    return `<div class="card-head"><span class="badge" style="--c:${H.esc(L.cor)};--tc:${H.esc(L.texto)}">${H.esc(L.nome)}</span>
      <h2>Para ${H.esc(to)}</h2></div>`;
  }

  function cardHtml(L, d, hw, live, fecha) {
    const last = `<p class="mt-last">Último metro: por volta ${H.esc(deHora(fecha))}</p>`;
    if (live && live.length) {
      const items = live.slice(0, N_NEXT).map(x => `<li><span class="wait">${H.esc(H.fmtWait(x.wait))}</span>
        <span class="time">${norm(x.dest) !== norm(d.to) ? 'só até ' + H.esc(x.dest) : ''}<span class="live">tempo real</span></span></li>`).join('');
      return `<article class="card">${cardHead(L, d.to)}<ul class="next">${items}</ul>${last}</article>`;
    }
    const n = every(hw.min);
    return `<article class="card">${cardHead(L, d.to)}
      <p class="mt-freq">Passa de <b>${n} em ${n}</b> minutos</p>
      ${hw.note ? `<p class="mt-note">${H.esc(hw.note)}</p>` : ''}
      <p class="mt-wait">Espera média: cerca de ${avgWait(hw.min)} min</p>
      ${last}</article>`;
  }

  function bandsTable(L, bands, sm, idx) {
    const ni = northIdx(L);
    const rows = bands.map(b => {
      const on = sm != null && sm >= H.toMins(b.de) && sm < H.toMins(b.ate);
      let txt;
      if (b.norte && ni > 0 && idx >= ni) txt = `${every(b.norte)} em ${every(b.norte)} min`;
      else {
        txt = `${every(b.min)} em ${every(b.min)} min`;
        if (b.norte && ni > 0) txt += `<span class="mt-sub">depois de ${H.esc(L.estacoes[ni - 1].nome)}: ${every(b.norte)} em ${every(b.norte)} min</span>`;
      }
      return `<tr${on ? ' class="on"' : ''}><td>${H.esc(b.de)}–${H.esc(H.fmtTime(H.toMins(b.ate)))}</td><td>${txt}</td></tr>`;
    }).join('');
    return `<details class="full mt-full"><summary>Ver de quanto em quanto tempo passa hoje</summary>
      <table class="mt-hw"><thead><tr><th>Hora</th><th>Passa de</th></tr></thead><tbody>${rows}</tbody></table></details>`;
  }

  function render() {
    if (!el) return;
    const box = el.querySelector('.mt-body');
    if (err) {
      box.innerHTML = H.errorHtml();
      box.querySelector('[data-retry]').addEventListener('click', load);
      return;
    }
    if (!data) return;
    const L = lineData(), code = stationCode();
    const idx = L.estacoes.findIndex(s => s.codigo === code);
    const S = L.estacoes;
    const now = H.lisbonParts();
    const { p: dayP, sm } = serviceDay(now);
    const hrs = hoursFor(dayP.ymd);
    const close = closeMins(hrs.fecha);
    const opens = H.toMins(hrs.abre);

    // Fechado: as estações fecham à hora de fecho (01:00) e abrem às 06:30, em todas as estações.
    const closed = sm >= close || sm < opens;
    if (closed) {
      // Mostrar o horário do dia que vai abrir (o dia de calendário atual)
      const bands = bandsFor(L, now);
      box.innerHTML = `<p class="banner">O metro está fechado. Abre ${H.esc(aHora(hoursFor(now.ymd).abre))}.</p>
        ${bandsTable(L, bands, null, idx)}`;
      return;
    }

    const bands = bandsFor(L, dayP);
    const b = bandAt(bands, sm);
    const live = RT_ON ? realtimeFor(L, idx, now) : null;

    let top = '';
    if (sm >= close - (data.horario.ultimas_entradas_min || 15))
      top += `<p class="banner">Últimas entradas até ${H.esc(aHora(hrs.fecha))}.</p>`;
    if (hrs.nota) top += `<p class="status">${H.esc(hrs.nota)}</p>`;
    if (live) {
      const age = Math.round((Date.now() - rt.at) / 1000);
      top += `<p class="status"><span class="live">Tempo real</span> — atualizado há ${age} s.</p>`;
    } else {
      top += `<p class="status">O Metro de Lisboa não dá horas exatas aqui — mostramos de quanto em quanto tempo passa.</p>`;
    }

    // Direções; na estação terminal só há um sentido
    const dirs = [];
    if (idx < S.length - 1) dirs.push({ key: 'fim', to: S[S.length - 1].nome });
    if (idx > 0) dirs.push({ key: 'ini', to: S[0].nome });
    const cards = dirs.map(d => cardHtml(L, d, headwayFor(L, b, idx, d.key), live ? live[d.key] : null, hrs.fecha)).join('');

    box.innerHTML = `${top}<div class="grid mt-grid">${cards}</div>${bandsTable(L, bands, sm, idx)}`;
  }

  function refreshRT() {
    if (!RT_ON || !data) return;
    fetchRealtime(stationCode());
  }

  // Carregar dados. H.getLocal guarda a promessa (mesmo falhada), por isso ao tentar de novo
  // vai-se buscar o ficheiro diretamente.
  let tries = 0;
  function load() {
    const p = tries++ === 0 ? H.getLocal(DATA)
      : fetch(DATA, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(DATA); return r.json(); });
    if (err) { err = null; el.querySelector('.mt-body').innerHTML = '<p class="empty">A carregar…</p>'; }
    p.then(d => { data = d; renderControls(); render(); refreshRT(); })
      .catch(e => { console.error('Metro:', e); err = true; render(); });
  }

  Tabs.register('metro', {
    init(root) {
      el = root;
      loadState();
      el.innerHTML = `<p class="intro">Metro de Lisboa — Linhas Amarela e Verde.</p>
        <div class="controls mt-controls"></div><div class="mt-body"><p class="empty">A carregar…</p></div>`;
      load();
    },
    refresh() { render(); refreshRT(); }
  });
})();

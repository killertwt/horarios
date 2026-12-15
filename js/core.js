/* core.js — utilitários partilhados. Carregado antes de bus.js, fertagus.js e metro.js.
   Expõe window.H (helpers) e window.Tabs (registo de separadores). */
(function () {
  const TZ = 'Europe/Lisbon';

  // Partes da data/hora atual em Lisboa, independentemente do fuso do visitante.
  function lisbonParts(d) {
    d = d || new Date();
    const f = new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short'
    });
    const p = {};
    for (const x of f.formatToParts(d)) p[x.type] = x.value;
    const wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday];
    return {
      y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, ss: +p.second, wd,
      ymd: p.year + p.month + p.day,               // "20261215"
      mins: (+p.hour) * 60 + (+p.minute) + (+p.second) / 60 // minutos desde a meia-noite (fração)
    };
  }

  // "HH:MM" ou "HH:MM:SS" (pode passar das 24h, ex. "25:10") -> minutos desde a meia-noite.
  function toMins(t) {
    const a = String(t).split(':');
    return (+a[0]) * 60 + (+a[1]) + (a[2] ? (+a[2]) / 60 : 0);
  }
  // minutos -> "HH:MM" (normaliza >= 24h)
  function fmtTime(mins) {
    let m = Math.round(mins) % 1440; if (m < 0) m += 1440;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }
  // Diferença em minutos -> texto curto ("agora", "4 min", "1 h 05")
  function fmtWait(diff) {
    if (diff < 0.75) return 'agora';
    const m = Math.round(diff);
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0');
  }

  // Espera para mostrar em grande: até 59 min mostra "N min"; a partir de 1 h mostra a hora ("às 20:10")
  // e a espera em pequeno. Devolve { big, small }.
  function bigWait(diff, mins) {
    if (diff < 60) return { big: fmtWait(diff), small: fmtTime(mins) };
    return { big: 'às ' + fmtTime(mins), small: 'daqui a ' + fmtWait(diff) };
  }
  // Mensagem de erro simples, com botão "Tentar de novo" (data-retry).
  function errorHtml() {
    return '<div class="errbox"><p>Não foi possível carregar os horários. Verifique a ligação à Internet.</p>' +
      '<button type="button" data-retry>Tentar de novo</button></div>';
  }

  // Feriados nacionais (Portugal) — fixos + móveis (Páscoa).
  function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4,
      f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30,
      i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7,
      m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31),
      da = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(Date.UTC(y, mo - 1, da));
  }
  function ymdUTC(dt) { return dt.toISOString().slice(0, 10).replace(/-/g, ''); }
  const holCache = {};
  function holidays(y) {
    if (holCache[y]) return holCache[y];
    const fixed = ['0101', '0425', '0501', '0610', '0815', '1005', '1101', '1201', '1208', '1225'];
    const s = new Set(fixed.map(x => y + x));
    const e = easter(y).getTime(), day = 864e5;
    s.add(ymdUTC(new Date(e - 2 * day)));  // Sexta-feira Santa
    s.add(ymdUTC(new Date(e)));            // Páscoa
    s.add(ymdUTC(new Date(e + 60 * day))); // Corpo de Deus
    return (holCache[y] = s);
  }
  function isHoliday(ymd) { return holidays(+ymd.slice(0, 4)).has(ymd); }

  // Tipo de dia para horários: 'uteis' | 'sabado' | 'domingo' (domingos e feriados)
  function dayType(p) {
    p = p || lisbonParts();
    if (p.wd === 0 || isHoliday(p.ymd)) return 'domingo';
    if (p.wd === 6) return 'sabado';
    return 'uteis';
  }
  // Data de ontem em Lisboa (para serviços depois da meia-noite)
  function shiftYmd(ymd, days) {
    const dt = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) + days * 864e5);
    return ymdUTC(dt);
  }
  function weekdayOf(ymd) {
    return new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8))).getUTCDay();
  }

  // Escapar texto para HTML
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // localStorage seguro
  const store = {
    get(k, def) { try { const v = localStorage.getItem('hor.' + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(k, v) { try { localStorage.setItem('hor.' + k, JSON.stringify(v)); } catch (e) { } }
  };

  // fetch JSON com timeout. Rejeita em erro (inclui bloqueio CSP no claude.ai).
  async function getJSON(url, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 8000);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  // Ficheiros locais do próprio site (data/*.json)
  const localCache = {};
  function getLocal(path) {
    if (!localCache[path]) localCache[path] = fetch(path).then(r => { if (!r.ok) throw new Error(path); return r.json(); })
      .catch(e => { delete localCache[path]; throw e; }); // permite "Tentar de novo"
    return localCache[path];
  }

  window.H = { TZ, lisbonParts, toMins, fmtTime, fmtWait, bigWait, errorHtml, holidays, isHoliday, dayType, shiftYmd, weekdayOf, esc, store, getJSON, getLocal };

  // Registo de separadores: cada módulo faz Tabs.register('bus', { init(el), refresh() })
  const reg = {};
  window.Tabs = {
    register(id, mod) { reg[id] = mod; },
    get(id) { return reg[id]; },
    all() { return reg; }
  };
})();

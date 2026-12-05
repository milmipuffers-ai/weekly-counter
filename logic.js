/* Weekly Counter — чистая логика подсчётов (без DOM).
 * Неделя: понедельник 00:00 — воскресенье 23:59:59.999 по местному времени.
 * Работает и в браузере (window.WCLogic), и в Node (module.exports) для тестов. */
(function (root) {
  'use strict';

  var DENOMS = [25, 30, 35, 40, 45, 50];
  var DAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  var DAY_FULL = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];

  function startOfDay(t) {
    var d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  // Через конструктор даты, а не +86400000: корректно при переходе на летнее/зимнее время.
  function addDays(date, n) {
    var d = new Date(date);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  }
  function dayIndex(t) { return (new Date(t).getDay() + 6) % 7; } // 0 = Пн … 6 = Вс
  function startOfWeek(t) { var d = startOfDay(t); return addDays(d, -dayIndex(d)); }

  function pad(n) { return String(n).padStart(2, '0'); }
  function dateKey(t) {
    var d = new Date(t);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function parseKey(k) {
    var p = String(k).split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }
  function weekKey(t) { return dateKey(startOfWeek(t)); }

  /** Итоги недели, начинающейся с weekStart (любая дата внутри недели тоже подойдёт). */
  function summarizeWeek(entries, weekStart, now) {
    var start = startOfWeek(weekStart);
    var end = addDays(start, 7); // не включительно
    var s = start.getTime(), e = end.getTime();
    var days = [];
    for (var i = 0; i < 7; i++) days.push({ index: i, date: addDays(start, i), sum: 0, count: 0, entries: [] });
    var perValue = {};
    DENOMS.forEach(function (v) { perValue[v] = 0; });
    var total = 0, count = 0;

    for (var j = 0; j < entries.length; j++) {
      var en = entries[j];
      if (en.ts < s || en.ts >= e) continue;
      var d = days[dayIndex(en.ts)];
      d.sum += en.v; d.count++; d.entries.push(en);
      total += en.v; count++;
      perValue[en.v] = (perValue[en.v] || 0) + 1;
    }
    days.forEach(function (d) { d.entries.sort(function (a, b) { return a.ts - b.ts; }); });

    var nowT = now == null ? Date.now() : +now;
    var isCurrent = nowT >= s && nowT < e;
    var elapsed = nowT < s ? 0 : (nowT >= e ? 7 : dayIndex(nowT) + 1);
    var best = null;
    days.forEach(function (d) { if (d.sum > 0 && (!best || d.sum > best.sum)) best = d; });

    return {
      start: start, end: end, key: dateKey(start), days: days, total: total, count: count,
      perValue: perValue, elapsed: elapsed, average: elapsed ? total / elapsed : 0,
      best: best, isCurrent: isCurrent, todayIndex: isCurrent ? dayIndex(nowT) : -1
    };
  }

  /** Ключи недель, в которых есть записи (по убыванию). */
  function weekKeys(entries) {
    var set = {};
    entries.forEach(function (e) { set[weekKey(e.ts)] = true; });
    return Object.keys(set).sort().reverse();
  }

  /** Проверка и очистка данных из резервной копии. */
  function sanitizeEntries(input) {
    var arr = Array.isArray(input) ? input : (input && Array.isArray(input.entries) ? input.entries : null);
    if (!arr) throw new Error('Файл не похож на резервную копию Weekly Counter');
    var out = [], seen = {};
    arr.forEach(function (raw, i) {
      if (!raw) return;
      var ts = Array.isArray(raw) ? raw[1] : (raw.ts != null ? raw.ts : raw.time);
      var v = Array.isArray(raw) ? raw[2] : (raw.v != null ? raw.v : raw.value);
      var id = Array.isArray(raw) ? raw[0] : raw.id;
      if (typeof ts === 'string') ts = Date.parse(ts);
      ts = Number(ts); v = Number(v);
      if (!isFinite(ts) || ts <= 0 || !isFinite(v) || v <= 0 || v > 1e6) return;
      id = typeof id === 'string' && /^[\w-]{1,48}$/.test(id) ? id : ('imp-' + Math.round(ts).toString(36) + '-' + i);
      if (seen[id]) return;
      seen[id] = true;
      out.push({ id: id, ts: Math.round(ts), v: v });
    });
    return out;
  }

  var nf = new Intl.NumberFormat('ru-RU');
  function formatNumber(n) { return nf.format(Math.round(n)); }
  function formatDecimal(n) {
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(n);
  }
  function formatTime(ts) {
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function formatDay(d, withYear) {
    var o = { day: 'numeric', month: 'long' };
    if (withYear) o.year = 'numeric';
    return new Intl.DateTimeFormat('ru-RU', o).format(d).replace(/\s?г\.$/, '');
  }
  function formatRange(weekStart, now) {
    var s = startOfWeek(weekStart), e = addDays(s, 6);
    var y = new Date(now == null ? Date.now() : now).getFullYear();
    var withYear = s.getFullYear() !== y || e.getFullYear() !== y;
    if (s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) {
      return s.getDate() + ' – ' + formatDay(e, withYear);
    }
    return formatDay(s, withYear && s.getFullYear() !== e.getFullYear()) + ' – ' + formatDay(e, withYear);
  }
  function plural(n, forms) {
    var a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return forms[2];
    if (b > 1 && b < 5) return forms[1];
    if (b === 1) return forms[0];
    return forms[2];
  }
  function taps(n) { return formatNumber(n) + ' ' + plural(n, ['нажатие', 'нажатия', 'нажатий']); }

  var api = {
    DENOMS: DENOMS, DAY_SHORT: DAY_SHORT, DAY_FULL: DAY_FULL,
    startOfDay: startOfDay, addDays: addDays, dayIndex: dayIndex, startOfWeek: startOfWeek,
    dateKey: dateKey, parseKey: parseKey, weekKey: weekKey,
    summarizeWeek: summarizeWeek, weekKeys: weekKeys, sanitizeEntries: sanitizeEntries,
    formatNumber: formatNumber, formatDecimal: formatDecimal, formatTime: formatTime,
    formatDay: formatDay, formatRange: formatRange, plural: plural, taps: taps
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WCLogic = api;
})(this);

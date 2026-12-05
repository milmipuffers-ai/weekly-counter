/* Weekly Counter — интерфейс, хранение данных, PWA. */
(function () {
  'use strict';
  var L = window.WCLogic;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var fmt = L.formatNumber;
  var APP_VERSION = '1.0.0';
  var MIRROR_KEY = 'wc-mirror-v1';
  var SETTINGS_KEY = 'wc-settings-v1';
  var EXPORT_KEY = 'wc-last-export';

  var TRASH = '<svg viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>';
  var CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>';

  var S = {
    entries: [],          // { id, ts, v } по возрастанию ts
    byId: new Map(),
    undo: [],             // { type: 'add', entry } | { type: 'del', entries }
    tab: 'counter',
    statsWeek: null,      // null = текущая неделя
    historyWeek: null,
    settings: { theme: 'auto', haptics: true }
  };

  /* ========================= Хранилище ========================= */
  var DB = (function () {
    var dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(function (res, rej) {
        if (!('indexedDB' in window)) { rej(new Error('IndexedDB недоступен')); return; }
        var r = indexedDB.open('weekly-counter', 1);
        r.onupgradeneeded = function () {
          var db = r.result;
          if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' });
        };
        r.onsuccess = function () {
          var db = r.result;
          db.onversionchange = function () { db.close(); };
          res(db);
        };
        r.onerror = function () { rej(r.error); };
        r.onblocked = function () { rej(new Error('IndexedDB заблокирован')); };
      });
      return dbp;
    }
    function run(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var tx = db.transaction('entries', mode);
          var req = fn(tx.objectStore('entries'));
          tx.oncomplete = function () { res(req ? req.result : undefined); };
          tx.onerror = tx.onabort = function () { rej(tx.error); };
        });
      });
    }
    return {
      all: function () { return run('readonly', function (st) { return st.getAll(); }); },
      put: function (list) { return run('readwrite', function (st) { list.forEach(function (e) { st.put(e); }); }); },
      del: function (ids) { return run('readwrite', function (st) { ids.forEach(function (id) { st.delete(id); }); }); },
      clear: function () { return run('readwrite', function (st) { st.clear(); }); }
    };
  })();

  var idbOk = true;
  var writeChain = Promise.resolve();
  // Все записи в IndexedDB идут строго по очереди — быстрые нажатия не теряются и не перемешиваются.
  function persist(op) {
    writeChain = writeChain.then(function () { if (idbOk) return op(); })
      .catch(function (err) { console.warn('IndexedDB:', err); idbOk = false; });
    scheduleMirror();
    return writeChain;
  }

  // Зеркальная копия в localStorage — второй независимый уровень защиты.
  var mirrorTimer = null;
  function scheduleMirror() { clearTimeout(mirrorTimer); mirrorTimer = setTimeout(writeMirror, 250); }
  function writeMirror() {
    clearTimeout(mirrorTimer); mirrorTimer = null;
    try {
      localStorage.setItem(MIRROR_KEY, JSON.stringify({
        savedAt: Date.now(),
        entries: S.entries.map(function (e) { return [e.id, e.ts, e.v]; })
      }));
    } catch (e) { /* переполнение или приватный режим */ }
  }
  function flushMirror() { if (mirrorTimer) writeMirror(); }
  function readMirror() {
    try {
      var raw = localStorage.getItem(MIRROR_KEY);
      return raw ? L.sanitizeEntries(JSON.parse(raw)) : [];
    } catch (e) { return []; }
  }

  function loadSettings() {
    try { Object.assign(S.settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch (e) {}
  }
  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings)); } catch (e) {}
  }

  function load() {
    return DB.all().catch(function (err) { console.warn(err); idbOk = false; return null; })
      .then(function (list) {
        var mirror = readMirror();
        if (!list || !list.length) {
          if (mirror.length) {
            list = mirror; // IndexedDB пуст или недоступен — восстанавливаем из зеркала
            if (idbOk) persist(function () { return DB.put(mirror); });
          } else list = [];
        }
        setEntries(list);
        writeMirror();
      });
  }

  function setEntries(list) {
    S.entries = list.slice().sort(function (a, b) { return a.ts - b.ts; });
    S.byId = new Map(S.entries.map(function (e) { return [e.id, e]; }));
  }

  function requestPersistence() {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then(renderBackupNote).catch(function () {});
    }
  }

  /* ========================= Изменение данных ========================= */
  var seq = 0, lastTs = 0;
  function uid() { return Date.now().toString(36) + '-' + (seq++).toString(36) + Math.random().toString(36).slice(2, 7); }

  function addEntries(list, record) {
    var added = list.filter(function (e) { return !S.byId.has(e.id); });
    if (!added.length) return added;
    added.forEach(function (e) { S.byId.set(e.id, e); });
    var last = S.entries.length ? S.entries[S.entries.length - 1].ts : -Infinity;
    S.entries = S.entries.concat(added);
    if (added.some(function (e) { return e.ts < last; }) || added.length > 1) {
      S.entries.sort(function (a, b) { return a.ts - b.ts; });
    }
    persist(function () { return DB.put(added); });
    if (record) S.undo.push({ type: 'add', entry: added[0] });
    return added;
  }

  function removeEntries(ids, record) {
    var set = new Set(ids);
    var removed = S.entries.filter(function (e) { return set.has(e.id); });
    if (!removed.length) return null;
    S.entries = S.entries.filter(function (e) { return !set.has(e.id); });
    removed.forEach(function (e) { S.byId.delete(e.id); });
    persist(function () { return DB.del(ids); });
    var act = { type: 'del', entries: removed };
    if (record) S.undo.push(act);
    return act;
  }

  function onAdd(v) {
    var ts = Date.now();
    if (ts <= lastTs) ts = lastTs + 1; // строго возрастающее время даже при очень быстрых нажатиях
    lastTs = ts;
    addEntries([{ id: uid(), ts: ts, v: v }], true);
    haptic();
    floatPlus(v);
    renderAll({ bump: true });
    if (S.entries.length === 1) requestPersistence();
  }

  function isActionLive(act) {
    if (!act) return false;
    if (act.type === 'add') return S.byId.has(act.entry.id);
    return act.entries.some(function (e) { return !S.byId.has(e.id); });
  }
  function fallbackUndo(now) {
    // Если в этой сессии действий нет — отменяем последнее добавление текущей недели.
    var start = L.startOfWeek(now).getTime();
    for (var i = S.entries.length - 1; i >= 0; i--) {
      if (S.entries[i].ts >= start && S.entries[i].ts <= now + 60000) return { type: 'add', entry: S.entries[i] };
      if (S.entries[i].ts < start) break;
    }
    return null;
  }
  function canUndo(now) {
    for (var i = S.undo.length - 1; i >= 0; i--) if (isActionLive(S.undo[i])) return true;
    return !!fallbackUndo(now);
  }
  function applyUndo(act) {
    if (act.type === 'add') {
      removeEntries([act.entry.id], false);
      toast('Отменено +' + fmt(act.entry.v));
    } else {
      addEntries(act.entries, false);
      toast(act.entries.length > 1 ? 'Записи восстановлены' : 'Запись восстановлена');
    }
    haptic();
    renderAll();
  }
  function undo() {
    var act;
    while ((act = S.undo.pop()) && !isActionLive(act)) { /* пропускаем устаревшие */ }
    if (!act) act = fallbackUndo(Date.now());
    if (!act) { toast('Нечего отменять'); return; }
    applyUndo(act);
  }

  function deleteEntry(id) {
    var act = removeEntries([id], true);
    if (!act) return;
    haptic();
    renderAll();
    var e = act.entries[0];
    toast('Удалено +' + fmt(e.v) + ' · ' + L.formatTime(e.ts), function () {
      var i = S.undo.indexOf(act);
      if (i >= 0) S.undo.splice(i, 1);
      if (isActionLive(act)) applyUndo(act);
    });
  }

  /* ========================= Отклик ========================= */
  var hapticLabel = null;
  function setupHaptics() {
    // В Safari на iOS 18+ переключение <input switch> даёт системную вибрацию.
    hapticLabel = document.createElement('label');
    hapticLabel.className = 'haptic-proxy';
    hapticLabel.setAttribute('aria-hidden', 'true');
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    hapticLabel.appendChild(input);
    document.body.appendChild(hapticLabel);
  }
  function haptic() {
    if (!S.settings.haptics) return;
    try {
      if (typeof navigator.vibrate === 'function') { navigator.vibrate(12); return; }
      if (hapticLabel) hapticLabel.click();
    } catch (e) {}
  }

  function animateNumber(el, to) {
    if (el._val === undefined || document.hidden) { el._val = to; el.textContent = fmt(to); return; }
    if (el._val === to && !el._raf) return;
    var from = el._shown !== undefined ? el._shown : el._val;
    el._val = to;
    cancelAnimationFrame(el._raf);
    var t0 = performance.now(), dur = 420;
    (function step(t) {
      var p = Math.min(1, (t - t0) / dur);
      var k = 1 - Math.pow(1 - p, 3);
      el._shown = Math.round(from + (to - from) * k);
      el.textContent = fmt(el._shown);
      el._raf = p < 1 ? requestAnimationFrame(step) : 0;
    })(t0);
  }

  function floatPlus(v) {
    var wrap = $('.hero-total-wrap');
    var s = document.createElement('span');
    s.className = 'float-plus';
    s.textContent = '+' + v;
    wrap.appendChild(s);
    setTimeout(function () { s.remove(); }, 820);
  }

  var toastTimer = null, toastAction = null;
  function toast(text, action) {
    var t = $('#toast'), btn = $('#toast-action');
    $('#toast-text').textContent = text;
    toastAction = action || null;
    btn.hidden = !action;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); toastAction = null; }, action ? 4500 : 2200);
  }

  function sheet(opts) {
    return new Promise(function (resolve) {
      var bd = $('#sheet-backdrop'), ok = $('#sheet-ok'), cancel = $('#sheet-cancel'), input = $('#sheet-input');
      $('#sheet-title').textContent = opts.title;
      $('#sheet-text').textContent = opts.text || '';
      ok.textContent = opts.ok || 'OK';
      ok.className = 'sheet-btn ' + (opts.destructive ? 'destructive' : 'primary');
      input.hidden = !opts.requireText;
      input.value = '';
      input.placeholder = opts.requireText || '';
      ok.disabled = !!opts.requireText;
      input.oninput = function () {
        ok.disabled = input.value.trim().toUpperCase() !== String(opts.requireText).toUpperCase();
      };
      bd.hidden = false;
      if (opts.requireText) setTimeout(function () { input.focus(); }, 50);
      function close(val) {
        bd.hidden = true; ok.onclick = cancel.onclick = bd.onclick = input.oninput = null;
        resolve(val);
      }
      ok.onclick = function () { close(true); };
      cancel.onclick = function () { close(false); };
      bd.onclick = function (e) { if (e.target === bd) close(false); };
    });
  }

  /* ========================= График ========================= */
  function Chart(el, opts) {
    opts = opts || {};
    var tag = opts.interactive ? 'button' : 'div';
    el.innerHTML = L.DAY_SHORT.map(function (d, i) {
      return '<' + tag + ' class="bar-col" data-i="' + i + '"' + (tag === 'button' ? ' type="button"' : '') + '>' +
        '<span class="bar-val"></span><span class="bar-track"><span class="bar"></span></span>' +
        '<span class="bar-label">' + d + '</span></' + tag + '>';
    }).join('');
    var cols = Array.prototype.slice.call(el.children);
    if (opts.onSelect) {
      el.addEventListener('click', function (e) {
        var c = e.target.closest('.bar-col');
        if (c) { haptic(); opts.onSelect(+c.dataset.i); }
      });
    }
    return {
      update: function (w, selected) {
        var max = Math.max.apply(null, w.days.map(function (d) { return d.sum; }).concat([1]));
        el.classList.toggle('has-selection', selected != null && selected !== w.todayIndex);
        cols.forEach(function (c, i) {
          var d = w.days[i];
          var h = d.sum ? Math.max(4, d.sum / max * 100) : 0;
          c.querySelector('.bar').style.height = h + '%';
          c.querySelector('.bar-val').textContent = d.sum ? fmt(d.sum) : '';
          c.classList.toggle('today', i === w.todayIndex);
          c.classList.toggle('selected', selected === i);
          c.classList.toggle('future', w.isCurrent && i > w.todayIndex);
          c.setAttribute('aria-label', L.DAY_FULL[i] + ': ' + fmt(d.sum));
        });
      }
    };
  }

  /* ========================= Панель недели (Статистика и История) ========================= */
  function WeekPanel(root) {
    root.innerHTML =
      '<div class="week-panel">' +
        '<div class="card chart-card"><div class="card-head"><span class="card-title">По дням</span><span class="card-meta" data-f="meta"></span></div><div class="chart" data-f="chart"></div></div>' +
        '<div class="card day-card"><div class="day-head"><div><div class="day-name" data-f="dayName"></div><div class="day-date" data-f="dayDate"></div></div>' +
          '<div class="day-sum"><span data-f="daySum"></span><small data-f="dayCount"></small></div></div>' +
          '<ul class="entry-list" data-f="list"></ul></div>' +
        '<div class="grid2">' +
          '<div class="card tile"><div class="tile-label">Сумма за неделю</div><div class="tile-value" data-f="total"></div><div class="tile-sub" data-f="totalSub"></div></div>' +
          '<div class="card tile"><div class="tile-label">Среднее за день</div><div class="tile-value" data-f="avg"></div><div class="tile-sub" data-f="avgSub"></div></div>' +
          '<div class="card tile"><div class="tile-label">Лучший день</div><div class="tile-value" data-f="best"></div><div class="tile-sub" data-f="bestSub"></div></div>' +
          '<div class="card tile"><div class="tile-label">Нажатий</div><div class="tile-value" data-f="count"></div><div class="tile-sub" data-f="countSub"></div></div>' +
        '</div>' +
        '<div class="card denoms-card"><div class="card-head"><span class="card-title">Номиналы</span><span class="card-meta">добавлений</span></div><div data-f="denoms"></div></div>' +
      '</div>';
    var f = function (n) { return root.querySelector('[data-f="' + n + '"]'); };
    var key = null, selected = null;
    var chart = Chart(f('chart'), { interactive: true, onSelect: function (i) { selected = i; render(); } });

    f('denoms').innerHTML = L.DENOMS.map(function (v) {
      return '<div class="denom" data-v="' + v + '"><span class="denom-v">' + v + '</span><span class="denom-track"><span class="denom-fill"></span></span><span class="denom-n">0</span></div>';
    }).join('');

    root.addEventListener('click', function (e) {
      var b = e.target.closest('.del-btn');
      root.querySelectorAll('.del-btn.confirm').forEach(function (x) {
        if (x !== b) { x.classList.remove('confirm'); x.lastChild.textContent = ''; }
      });
      if (!b) return;
      if (b.classList.contains('confirm')) { deleteEntry(b.dataset.id); return; }
      b.classList.add('confirm');
      b.lastChild.textContent = 'Удалить';
      haptic();
    });

    function render(newKey) {
      if (newKey !== undefined && newKey !== key) { key = newKey; selected = null; }
      var now = Date.now();
      var w = L.summarizeWeek(S.entries, L.parseKey(key), now);
      if (selected == null) selected = w.isCurrent ? w.todayIndex : (w.best ? w.best.index : 0);
      chart.update(w, selected);
      f('meta').textContent = w.isCurrent ? 'Нажмите на день' : L.formatRange(w.start, now);

      var d = w.days[selected];
      var todayKey = L.dateKey(now), yKey = L.dateKey(L.addDays(new Date(now), -1)), dk = L.dateKey(d.date);
      f('dayName').textContent = dk === todayKey ? 'Сегодня' : dk === yKey ? 'Вчера' : L.DAY_FULL[selected];
      f('dayDate').textContent = (dk === todayKey || dk === yKey ? L.DAY_FULL[selected] + ', ' : '') +
        L.formatDay(d.date, d.date.getFullYear() !== new Date(now).getFullYear());
      f('daySum').textContent = fmt(d.sum);
      f('dayCount').textContent = L.taps(d.count);
      f('list').innerHTML = d.entries.length ? d.entries.slice().reverse().map(function (e) {
        return '<li class="entry"><span class="entry-time">' + L.formatTime(e.ts) + '</span>' +
          '<span class="entry-val">+' + fmt(e.v) + '</span>' +
          '<button class="del-btn" data-id="' + e.id + '" aria-label="Удалить запись">' + TRASH + '<span></span></button></li>';
      }).join('') : '<li class="empty">' + (w.isCurrent && selected > w.todayIndex ? 'Этот день ещё не наступил' : 'Добавлений нет') + '</li>';

      f('total').textContent = fmt(w.total);
      f('totalSub').textContent = w.isCurrent ? 'текущая неделя' : 'итог недели';
      f('avg').textContent = w.elapsed ? L.formatDecimal(w.average) : '—';
      f('avgSub').textContent = w.isCurrent ? 'за ' + w.elapsed + ' ' + L.plural(w.elapsed, ['день', 'дня', 'дней']) + ' с понедельника' : 'за 7 дней';
      f('best').textContent = w.best ? fmt(w.best.sum) : '—';
      f('bestSub').textContent = w.best ? L.DAY_FULL[w.best.index] : 'пока нет данных';
      f('count').textContent = fmt(w.count);
      f('countSub').textContent = L.plural(w.count, ['добавление', 'добавления', 'добавлений']);

      var maxN = Math.max.apply(null, L.DENOMS.map(function (v) { return w.perValue[v] || 0; }).concat([1]));
      L.DENOMS.forEach(function (v) {
        var row = f('denoms').querySelector('[data-v="' + v + '"]');
        var n = w.perValue[v] || 0;
        row.querySelector('.denom-fill').style.width = (n / maxN * 100) + '%';
        row.querySelector('.denom-n').textContent = fmt(n);
      });
      return w;
    }
    return { render: render, select: function (i) { selected = i; } };
  }

  /* ========================= Рендер экранов ========================= */
  var miniChart, statsPanel, historyPanel;

  function renderCounter(opts) {
    var now = Date.now();
    var w = L.summarizeWeek(S.entries, now, now);
    var today = w.days[w.todayIndex];
    $('#c-range').textContent = L.formatRange(w.start, now);
    animateNumber($('#c-total'), w.total);
    animateNumber($('#c-today'), today.sum);
    $('#c-today-taps').textContent = L.taps(today.count);
    animateNumber($('#c-week-taps'), w.count);
    $('#c-week-taps-label').textContent = L.plural(w.count, ['нажатие', 'нажатия', 'нажатий']);
    miniChart.update(w, null);
    $('#c-undo').disabled = !canUndo(now);
    if (opts && opts.bump) {
      var el = $('#c-total');
      el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
    }
  }

  function renderStats() {
    var now = Date.now();
    var cur = L.weekKey(now);
    var key = S.statsWeek && S.statsWeek < cur ? S.statsWeek : cur;
    var w = statsPanel.render(key);
    $('#s-range').textContent = L.formatRange(w.start, now);
    var diff = Math.round((L.startOfWeek(now) - w.start) / (7 * 864e5));
    $('#s-range-sub').textContent = diff === 0 ? 'Текущая неделя' : diff === 1 ? 'Прошлая неделя' :
      diff + ' ' + L.plural(diff, ['неделю', 'недели', 'недель']) + ' назад';
    var keys = L.weekKeys(S.entries);
    var oldest = keys.length ? keys[keys.length - 1] : cur;
    $('#s-prev').disabled = key <= oldest;
    $('#s-next').disabled = key >= cur;
  }

  function groupByWeek() {
    var map = {};
    S.entries.forEach(function (e) { var k = L.weekKey(e.ts); (map[k] = map[k] || []).push(e); });
    return map;
  }

  function renderHistory() {
    var now = Date.now(), cur = L.weekKey(now);
    var groups = groupByWeek();
    var keys = Object.keys(groups);
    if (keys.indexOf(cur) < 0) keys.push(cur);
    keys.sort().reverse();
    $('#h-weeks').innerHTML = keys.map(function (k) {
      var w = L.summarizeWeek(groups[k] || [], L.parseKey(k), now);
      var max = Math.max.apply(null, w.days.map(function (d) { return d.sum; }).concat([1]));
      var spark = w.days.map(function (d) { return '<i style="height:' + (d.sum ? Math.max(10, d.sum / max * 100) : 8) + '%;' + (d.sum ? '' : 'opacity:.35') + '"></i>'; }).join('');
      return '<button class="week-row' + (k === cur ? ' current' : '') + '" data-week="' + k + '">' +
        '<span class="week-spark">' + spark + '</span>' +
        '<span class="row-text"><div class="row-title">' + L.formatRange(w.start, now) + (k === cur ? '<span class="badge">Сейчас</span>' : '') + '</div>' +
        '<div class="row-sub">' + L.taps(w.count) + '</div></span>' +
        '<span class="row-value">' + fmt(w.total) + '</span>' + CHEV + '</button>';
    }).join('');
    $('#h-meta').textContent = 'Всего записей: ' + fmt(S.entries.length) + ' · Weekly Counter ' + APP_VERSION;
    renderBackupNote();
    if (S.historyWeek) renderHistoryDetail();
  }

  function renderHistoryDetail() {
    var now = Date.now();
    var w = historyPanel.render(S.historyWeek);
    $('#h-detail-title').textContent = L.formatRange(w.start, now);
    $('#h-detail-sub').textContent = (w.isCurrent ? 'Текущая неделя · ' : '') + 'итог ' + fmt(w.total) + ' · ' + L.taps(w.count);
  }

  function renderBackupNote() {
    var last = +localStorage.getItem(EXPORT_KEY) || 0;
    var text = last
      ? 'Последний экспорт: ' + L.formatDay(new Date(last)) + ' в ' + L.formatTime(last) + '.'
      : 'Резервная копия ещё не создавалась.';
    text += ' Файл копии защищает данные, если браузер очистит хранилище. Делайте экспорт раз в неделю.';
    var el = $('#h-backup-note');
    el.textContent = text;
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(function (p) {
        if (p) el.textContent = text + ' Хранилище защищено от автоматической очистки.';
      }).catch(function () {});
    }
  }

  var renderQueued = false;
  function renderAll(opts) {
    renderCounter(opts);
    if (S.tab === 'stats') renderStats();
    if (S.tab === 'history') renderHistory();
  }
  function renderSoon() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(function () { renderQueued = false; renderAll(); });
  }

  /* ========================= Навигация ========================= */
  function switchTab(tab) {
    if (tab === S.tab) {
      if (tab === 'history' && S.historyWeek) closeHistoryDetail();
      else $('#view-' + tab).scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    S.tab = tab;
    document.querySelectorAll('.tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + tab); });
    renderAll();
    haptic();
  }

  function openHistoryDetail(key) {
    S.historyWeek = key;
    renderHistoryDetail();
    $('#view-history').scrollTop = 0;
    $('#view-history .pages').classList.add('detail-open');
    $('#h-detail-page').setAttribute('aria-hidden', 'false');
  }
  function closeHistoryDetail() {
    S.historyWeek = null;
    $('#view-history .pages').classList.remove('detail-open');
    $('#h-detail-page').setAttribute('aria-hidden', 'true');
    $('#view-history').scrollTop = 0;
    renderHistory();
  }

  /* ========================= Тема ========================= */
  function applyTheme() {
    var t = S.settings.theme, root = document.documentElement;
    if (t === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t);
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    if (metas.length === 2) {
      metas[0].content = t === 'dark' ? '#000000' : '#F2F2F7';
      metas[1].content = t === 'light' ? '#F2F2F7' : '#000000';
    }
    document.querySelectorAll('#h-theme button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.theme === t);
      b.setAttribute('aria-checked', b.dataset.theme === t);
    });
  }

  /* ========================= Экспорт / импорт / удаление ========================= */
  function exportData() {
    var now = new Date();
    var data = {
      app: 'weekly-counter', version: 1, exportedAt: now.toISOString(), count: S.entries.length,
      entries: S.entries.map(function (e) { return { id: e.id, ts: e.ts, v: e.v, time: new Date(e.ts).toISOString() }; })
    };
    var json = JSON.stringify(data, null, 1);
    var name = 'weekly-counter-backup-' + L.dateKey(now) + '.json';
    var blob = new Blob([json], { type: 'application/json' });
    var done = function () {
      localStorage.setItem(EXPORT_KEY, String(Date.now()));
      renderBackupNote();
      toast('Резервная копия сохранена');
    };
    var download = function () {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      done();
    };
    var file;
    try { file = new File([blob], name, { type: 'application/json' }); } catch (e) { file = null; }
    var mobile = matchMedia('(pointer: coarse)').matches;
    if (mobile && file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: 'Weekly Counter — резервная копия' })
        .then(done)
        .catch(function (err) { if (!err || err.name !== 'AbortError') download(); });
    } else download();
  }

  function importFile(file) {
    if (!file) return;
    file.text().then(function (text) {
      var list = L.sanitizeEntries(JSON.parse(text));
      var fresh = list.filter(function (e) { return !S.byId.has(e.id); });
      if (!fresh.length) { toast(list.length ? 'Новых записей нет — всё уже есть' : 'В файле нет записей'); return; }
      addEntries(fresh, false);
      renderAll();
      toast('Добавлено ' + fmt(fresh.length) + ' ' + L.plural(fresh.length, ['запись', 'записи', 'записей']));
    }).catch(function (err) {
      console.warn(err);
      toast('Не удалось прочитать файл');
    });
  }

  function wipeAll() {
    if (!S.entries.length) { toast('Данных пока нет'); return; }
    sheet({
      title: 'Удалить все данные?',
      text: 'Будут удалены все ' + fmt(S.entries.length) + ' ' + L.plural(S.entries.length, ['запись', 'записи', 'записей']) +
        ' за все недели. Отменить это нельзя. Рекомендуем сначала сделать экспорт.',
      ok: 'Далее', destructive: true
    }).then(function (ok) {
      if (!ok) return false;
      return sheet({
        title: 'Подтвердите удаление',
        text: 'Введите слово УДАЛИТЬ, чтобы стереть все данные без возможности восстановления.',
        ok: 'Удалить', destructive: true, requireText: 'УДАЛИТЬ'
      });
    }).then(function (ok) {
      if (!ok) return;
      setEntries([]);
      S.undo = [];
      persist(function () { return DB.clear(); });
      try { localStorage.removeItem(MIRROR_KEY); } catch (e) {}
      clearTimeout(mirrorTimer); mirrorTimer = null;
      S.statsWeek = null;
      if (S.historyWeek) closeHistoryDetail();
      renderAll();
      toast('Все данные удалены');
    });
  }

  /* ========================= Запуск ========================= */
  function bind() {
    // Кнопки добавления
    var pad = $('#c-pad');
    pad.addEventListener('click', function (e) {
      var b = e.target.closest('.add-btn');
      if (b) onAdd(+b.dataset.v);
    });
    $('#c-undo').addEventListener('click', undo);
    $('#c-chart-card').addEventListener('click', function () { S.statsWeek = null; switchTab('stats'); });
    document.addEventListener('touchstart', function () {}, { passive: true }); // включает :active в iOS Safari

    $('#tabbar').addEventListener('click', function (e) {
      var b = e.target.closest('.tab');
      if (b) switchTab(b.dataset.tab);
    });

    $('#s-prev').addEventListener('click', function () {
      var cur = S.statsWeek || L.weekKey(Date.now());
      S.statsWeek = L.dateKey(L.addDays(L.parseKey(cur), -7));
      haptic(); renderStats();
    });
    $('#s-next').addEventListener('click', function () {
      var cur = S.statsWeek || L.weekKey(Date.now());
      var next = L.dateKey(L.addDays(L.parseKey(cur), 7));
      S.statsWeek = next >= L.weekKey(Date.now()) ? null : next;
      haptic(); renderStats();
    });

    $('#h-weeks').addEventListener('click', function (e) {
      var r = e.target.closest('.week-row');
      if (r) { haptic(); openHistoryDetail(r.dataset.week); }
    });
    $('#h-back').addEventListener('click', closeHistoryDetail);
    $('#h-export').addEventListener('click', exportData);
    $('#h-import-file').addEventListener('change', function (e) {
      importFile(e.target.files && e.target.files[0]);
      e.target.value = '';
    });
    $('#h-wipe').addEventListener('click', wipeAll);
    $('#h-theme').addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      S.settings.theme = b.dataset.theme;
      saveSettings(); applyTheme(); haptic();
    });
    var hs = $('#h-haptics');
    hs.checked = S.settings.haptics;
    hs.addEventListener('change', function () {
      S.settings.haptics = hs.checked;
      saveSettings(); haptic();
    });

    $('#toast-action').addEventListener('click', function () {
      var fn = toastAction;
      $('#toast').classList.remove('show');
      toastAction = null;
      if (fn) fn();
    });

    // Смена дня/недели: при возвращении в приложение и по таймеру
    var lastDay = L.dateKey(Date.now());
    function checkDay() {
      var k = L.dateKey(Date.now());
      if (k !== lastDay) { lastDay = k; renderAll(); }
    }
    setInterval(checkDay, 20000);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flushMirror(); else { checkDay(); renderSoon(); }
    });
    window.addEventListener('pageshow', function () { checkDay(); renderSoon(); });
    window.addEventListener('pagehide', flushMirror);
    window.addEventListener('focus', checkDay);
  }

  function registerSW() {
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('SW:', e); });
    });
  }

  function init() {
    loadSettings();
    applyTheme();
    setupHaptics();
    miniChart = Chart($('#c-chart'), { interactive: false });
    statsPanel = WeekPanel($('#s-panel'));
    historyPanel = WeekPanel($('#h-panel'));
    bind();
    renderCounter();
    load().then(function () { renderAll(); }).catch(function (e) { console.error(e); renderAll(); });
    registerSW();
  }

  // Для автотестов
  window.__WC = { state: S, flush: function () { flushMirror(); return writeChain; } };

  init();
})();

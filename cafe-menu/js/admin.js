'use strict';

(function () {

  /* ===== Настройки ===== */
  const cfg = window.MAISON_CONFIG || {};
  const BASE = (cfg.SUPABASE_URL || '').replace(/\/$/, '');
  const KEY = cfg.SUPABASE_ANON_KEY || '';
  const SESSION_KEY = 'maison-admin-session';
  const CATS = { coffee: 'Кофе', drinks: 'Напитки', breakfast: 'Завтраки', desserts: 'Десерты', mains: 'Основные блюда' };
  const STATUSES = { active: 'В продаже', stop: 'Стоп-лист', soon: 'Скоро в продаже', hidden: 'Скрыто' };

  const $ = (id) => document.getElementById(id);
  let session = readSession();
  let items = [];
  let editingId = null;
  let imageUrl = null;      // текущее сохранённое фото
  let pendingBlob = null;   // новое фото, ещё не загруженное
  let previewSrc = null;
  let orders = [];
  let knownNew = null;
  let ordersTimer = null;
  let drag = null;

  /* ===== Утилиты ===== */
  function el(tag, props, kids) {
    const n = document.createElement(tag);
    Object.keys(props || {}).forEach((k) => {
      if (k === 'class') n.className = props[k];
      else if (k === 'text') n.textContent = props[k];
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), props[k]);
      else n.setAttribute(k, props[k]);
    });
    (kids || []).forEach((c) => n.append(c));
    return n;
  }

  let toastTimer = null;
  function toast(msg, isError) {
    const t = $('toast');
    t.textContent = (isError ? '⚠  ' : '✓  ') + msg;
    t.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, 2800);
  }

  function errMsg(e) {
    if (e && (e.status === 401 || e.status === 403 || /row-level|policy|permission/i.test(e.message || ''))) {
      return 'Нет прав на изменение. Проверьте, что аккаунт добавлен в таблицу admins.';
    }
    return (e && e.message) || 'Что-то пошло не так';
  }

  function safeColor(v, fb) { return /^#[0-9a-f]{6}$/i.test(v || '') ? v : fb; }
  function safeUrl(u) { return /^https?:\/\//i.test(u || '') ? u : null; }

  function show(view) {
    $('setupView').hidden = view !== 'setup';
    $('loginView').hidden = view !== 'login';
    $('appView').hidden = view !== 'app';
  }

  /* ===== Сессия и авторизация ===== */
  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
  }
  function writeSession(s) {
    try {
      if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      else localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* хранилище недоступно */ }
  }

  async function authRequest(grant, body) {
    const res = await fetch(BASE + '/auth/v1/token?grant_type=' + grant, {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = data.error_code || data.error || '';
      const raw = data.error_description || data.msg || data.message || '';
      if (code === 'invalid_credentials') throw new Error('Неверный email или пароль');
      if (code === 'email_not_confirmed') throw new Error('Email не подтверждён. В Supabase откройте пользователя и подтвердите его, либо создайте заново с галочкой Auto Confirm User.');
      if (/api key/i.test(raw)) throw new Error('Неверный ключ в js/config.js (SUPABASE_ANON_KEY). Скопируйте его заново из Project Settings → API.');
      throw new Error(raw || 'Ошибка входа (код ' + res.status + ')');
    }
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + data.expires_in * 1000,
      email: (data.user && data.user.email) || (session && session.email) || ''
    };
  }

  async function getToken() {
    if (!session) throw new Error('Войдите в админ-панель');
    if (session.expires_at - Date.now() < 60000) {
      try {
        session = await authRequest('refresh_token', { refresh_token: session.refresh_token });
        writeSession(session);
      } catch (e) {
        logout();
        throw new Error('Сессия истекла, войдите снова');
      }
    }
    return session.access_token;
  }

  function logout() {
    session = null;
    items = [];
    orders = [];
    knownNew = null;
    clearInterval(ordersTimer);
    writeSession(null);
    show('login');
  }

  /* ===== Запросы к Supabase ===== */
  async function api(path, opts) {
    opts = opts || {};
    const token = await getToken();
    const res = await fetch(BASE + path, {
      method: opts.method || 'GET',
      headers: Object.assign({ apikey: KEY, Authorization: 'Bearer ' + token }, opts.headers || {}),
      body: opts.body
    });
    if (!res.ok) {
      let msg = '';
      try { const j = await res.json(); msg = j.message || j.error || ''; } catch (e) { /* без тела */ }
      const err = new Error(msg || 'Ошибка ' + res.status);
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  function rest(path, method, payload) {
    return api('/rest/v1/' + path, {
      method: method,
      headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: payload ? JSON.stringify(payload) : undefined
    });
  }

  // PostgREST при отказе RLS на UPDATE/DELETE возвращает пустой массив, а не ошибку
  function requireRows(rows) {
    if (!rows || !rows.length) {
      const e = new Error('Нет прав на изменение');
      e.status = 403;
      throw e;
    }
    return rows;
  }

  /* ===== Вход в приложение ===== */
  async function enterApp() {
    const admin = await rest('admins?select=user_id', 'GET');
    if (!admin || !admin.length) {
      logout();
      showLoginError('Этот аккаунт не добавлен в администраторы. Выполните последний шаг из sql/setup.sql.');
      throw new Error('not admin');
    }
    $('whoEmail').textContent = session.email || '';
    show('app');
    await loadItems();
    loadOrders(true);
    clearInterval(ordersTimer);
    ordersTimer = setInterval(() => { if (session && !document.hidden) loadOrders(true); }, 20000);
  }

  function showLoginError(msg) {
    const p = $('loginError');
    p.textContent = msg;
    p.hidden = !msg;
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showLoginError('');
    const btn = $('loginBtn');
    btn.disabled = true;
    btn.textContent = 'Входим…';
    try {
      session = await authRequest('password', { email: $('loginEmail').value.trim(), password: $('loginPass').value });
      writeSession(session);
      await enterApp();
      $('loginPass').value = '';
    } catch (err) {
      if (err.message !== 'not admin') {
        session = null;
        writeSession(null);
        showLoginError(err.message);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = 'Войти';
    }
  });

  $('logoutBtn').addEventListener('click', logout);

  /* ===== Данные ===== */
  function sortItems() {
    items.sort((a, b) => (a.sort_order - b.sort_order) || String(a.created_at).localeCompare(String(b.created_at)));
  }

  async function loadItems() {
    try {
      items = (await rest('menu_items?select=*&order=sort_order.asc,created_at.asc', 'GET')) || [];
      render();
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  async function patchItem(id, patch, okText) {
    try {
      const rows = requireRows(await rest('menu_items?id=eq.' + id, 'PATCH', patch));
      const i = items.findIndex((x) => x.id === id);
      if (i > -1) items[i] = rows[0];
      toast(okText || 'Сохранено');
    } catch (e) {
      toast(errMsg(e), true);
    }
    render();
  }

  async function deleteItem(item) {
    const ok = await askConfirm({
      title: 'Удалить блюдо?',
      text: '«' + item.name + '» будет удалено навсегда. Если блюдо нужно просто убрать с сайта, поставьте статус «Скрыто».',
      okText: 'Удалить',
      danger: true
    });
    if (!ok) return;
    try {
      requireRows(await rest('menu_items?id=eq.' + item.id, 'DELETE'));
      items = items.filter((x) => x.id !== item.id);
      toast('Блюдо удалено');
    } catch (e) {
      toast(errMsg(e), true);
    }
    render();
  }

  /* ===== Отрисовка ===== */
  function renderSummary() {
    const count = (s) => items.filter((i) => i.status === s).length;
    const defs = [
      ['', 'Всего блюд', items.length],
      ['', 'В продаже', count('active')],
      ['stop', 'Стоп-лист', count('stop')],
      ['soon', 'Скоро', count('soon')],
      ['', 'Скрыто', count('hidden')]
    ];
    const box = $('summary');
    box.textContent = '';
    defs.forEach((d) => {
      box.append(el('div', { class: 'sum ' + d[0] }, [el('strong', { text: String(d[2]) }), el('span', { text: d[1] })]));
    });
  }

  function buildRow(item) {
    const thumb = el('div', { class: 'r-thumb', 'aria-hidden': 'true' });
    thumb.style.setProperty('--g1', safeColor(item.g1, '#3b2314'));
    thumb.style.setProperty('--g2', safeColor(item.g2, '#8a5a3c'));
    if (safeUrl(item.image_url)) {
      thumb.append(el('img', { src: item.image_url, alt: '', loading: 'lazy' }));
    } else {
      thumb.textContent = item.emoji || '🍽️';
    }

    const priceInput = el('input', {
      type: 'number', min: '0', step: '1', value: String(Number(item.price)),
      'aria-label': 'Цена: ' + item.name
    });
    priceInput.addEventListener('change', () => {
      const v = Number(priceInput.value);
      if (priceInput.value === '' || isNaN(v) || v < 0) {
        toast('Введите корректную цену', true);
        render();
        return;
      }
      patchItem(item.id, { price: v }, 'Цена обновлена');
    });

    const discInput = el('input', {
      type: 'number', min: '0', max: '90', step: '1', value: String(item.discount_percent || 0),
      'aria-label': 'Скидка в процентах: ' + item.name, title: 'Скидка, %'
    });
    discInput.addEventListener('change', () => {
      const v = Number(discInput.value);
      if (discInput.value === '' || !Number.isInteger(v) || v < 0 || v > 90) {
        toast('Скидка: целое число от 0 до 90', true);
        render();
        return;
      }
      patchItem(item.id, { discount_percent: v }, v ? 'Скидка ' + v + '%' : 'Скидка убрана');
    });

    const disc = item.discount_percent || 0;
    const finalPrice = Math.round(Number(item.price) * (100 - disc) / 100);
    const subline = (CATS[item.category] || '') + (disc ? ' · со скидкой ' + finalPrice + ' ₽' : '');

    const select = el('select', { 'aria-label': 'Статус: ' + item.name });
    Object.keys(STATUSES).forEach((k) => {
      const o = el('option', { value: k, text: STATUSES[k] });
      if (k === item.status) o.selected = true;
      select.append(o);
    });
    select.addEventListener('change', () => {
      patchItem(item.id, { status: select.value }, 'Статус: ' + STATUSES[select.value]);
    });

    const handle = el('button', {
      class: 'drag-handle', type: 'button', text: '⋮⋮', title: 'Потяните, чтобы изменить порядок',
      'aria-label': 'Изменить место блюда «' + item.name + '». Стрелки вверх и вниз двигают его'
    });
    handle.addEventListener('pointerdown', (e) => startDrag(e, handle.closest('.row')));
    handle.addEventListener('pointermove', (e) => { if (drag && drag.pid === e.pointerId) drag.y = e.clientY; });
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        moveByKey(item.id, e.key === 'ArrowUp' ? -1 : 1);
      }
    });

    return el('div', { class: 'row s-' + item.status, 'data-id': item.id }, [
      handle,
      thumb,
      el('div', { class: 'r-main' }, [el('strong', { text: item.name }), el('span', { text: subline })]),
      el('div', { class: 'r-price' }, [
        el('span', { class: 'lbl', text: 'Цена' }), priceInput, el('span', { text: '₽' }),
        el('span', { class: 'lbl', text: 'Скидка' }), discInput, el('span', { text: '%' })
      ]),
      el('div', { class: 'r-status' }, [select]),
      el('div', { class: 'r-actions' }, [
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Редактировать ' + item.name, title: 'Редактировать', text: '✎', onclick: () => openEdit(item) }),
        el('button', { class: 'icon-btn danger', type: 'button', 'aria-label': 'Удалить ' + item.name, title: 'Удалить', text: '🗑', onclick: () => deleteItem(item) })
      ])
    ]);
  }

  function render() {
    renderSummary();
    const q = $('search').value.trim().toLowerCase();
    const cat = $('filterCat').value;
    const st = $('filterStatus').value;
    const list = $('list');
    list.textContent = '';
    const shown = items.filter((i) =>
      (!q || i.name.toLowerCase().indexOf(q) > -1) && (!cat || i.category === cat) && (!st || i.status === st));
    if (!shown.length) {
      list.append(el('p', { class: 'empty-list', text: items.length ? 'Ничего не найдено' : 'Пока нет блюд. Нажмите «Добавить блюдо».' }));
      return;
    }
    shown.forEach((i) => list.append(buildRow(i)));
  }

  ['search', 'filterCat', 'filterStatus'].forEach((id) => $(id).addEventListener('input', render));

  /* ===== Окно подтверждения ===== */
  function askConfirm(opts) {
    return new Promise((resolve) => {
      const dlg = $('confirmDialog');
      let result = false;
      $('confirmTitle').textContent = opts.title;
      $('confirmText').textContent = opts.text;
      $('confirmIcon').textContent = opts.danger ? '!' : '?';
      const ok = $('confirmOk');
      ok.textContent = opts.okText || 'Подтвердить';
      ok.classList.toggle('danger-btn', !!opts.danger);
      $('confirmCancel').textContent = opts.cancelText || 'Отмена';
      ok.onclick = () => { result = true; dlg.close(); };
      $('confirmCancel').onclick = () => dlg.close();
      dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
      dlg.addEventListener('close', () => resolve(result), { once: true });
      dlg.showModal();
      $('confirmCancel').focus();
    });
  }

  /* ===== Порядок блюд: перетаскивание ===== */
  function shownIds() {
    return Array.from($('list').querySelectorAll('.row')).map((r) => r.dataset.id);
  }

  // ids — новый порядок показанных блюд; остальные блюда остаются на своих местах
  async function commitOrder(ids) {
    const set = new Set(ids);
    const byId = new Map(items.map((i) => [i.id, i]));
    const next = items.slice();
    let k = 0;
    items.forEach((it, pos) => { if (set.has(it.id)) next[pos] = byId.get(ids[k++]); });

    const changes = [];
    next.forEach((it, i) => {
      const so = (i + 1) * 10;
      if (it.sort_order !== so) changes.push({ id: it.id, so: so, item: it });
    });
    if (!changes.length) return;
    changes.forEach((c) => { c.item.sort_order = c.so; });
    items = next;
    render();

    try {
      await Promise.all(changes.map((c) =>
        rest('menu_items?id=eq.' + c.id, 'PATCH', { sort_order: c.so }).then(requireRows)));
      toast('Порядок сохранён');
    } catch (e) {
      toast(errMsg(e), true);
      await loadItems();
    }
  }

  function moveByKey(id, delta) {
    const ids = shownIds();
    const i = ids.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    ids.splice(j, 0, ids.splice(i, 1)[0]);
    commitOrder(ids).then(() => {
      const h = document.querySelector('.row[data-id="' + id + '"] .drag-handle');
      if (h) h.focus();
    });
  }

  function dragFrame() {
    if (!drag) return;
    const row = drag.row;
    const list = $('list');
    if (drag.y < 90) window.scrollBy(0, -14);
    else if (drag.y > window.innerHeight - 90) window.scrollBy(0, 14);

    row.style.transform = 'none';
    const want = drag.y - drag.grab; // где должен быть верх блюда на экране
    let prev = row.previousElementSibling;
    while (prev && want < prev.getBoundingClientRect().top + prev.offsetHeight / 2) {
      list.insertBefore(row, prev);
      prev = row.previousElementSibling;
    }
    let next = row.nextElementSibling;
    while (next && want + row.offsetHeight > next.getBoundingClientRect().top + next.offsetHeight / 2) {
      list.insertBefore(row, next.nextElementSibling);
      next = row.nextElementSibling;
    }
    const top = row.getBoundingClientRect().top;
    row.style.transform = 'translateY(' + (want - top) + 'px)';
    drag.raf = requestAnimationFrame(dragFrame);
  }

  function startDrag(e, row) {
    if (drag || !row) return;
    e.preventDefault();
    const rect = row.getBoundingClientRect();
    drag = { row: row, y: e.clientY, grab: e.clientY - rect.top, pid: e.pointerId, start: shownIds().join(), raf: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
    row.classList.add('dragging');
    document.body.classList.add('dragging-active');
    drag.raf = requestAnimationFrame(dragFrame);
  }

  function endDrag() {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    const ids = shownIds();
    const changed = ids.join() !== drag.start;
    drag.row.classList.remove('dragging');
    drag.row.style.transform = '';
    document.body.classList.remove('dragging-active');
    drag = null;
    if (changed) commitOrder(ids);
  }

  /* ===== Редактирование ===== */
  const dlg = $('editDialog');

  function updatePreview() {
    const p = $('photoPreview');
    p.style.setProperty('--g1', safeColor($('fG1').value, '#3b2314'));
    p.style.setProperty('--g2', safeColor($('fG2').value, '#8a5a3c'));
    p.textContent = '';
    if (previewSrc) p.append(el('img', { src: previewSrc, alt: '' }));
    else p.textContent = $('fEmoji').value || '🍽️';
    $('photoCrop').hidden = !previewSrc;
  }

  function resetPhotoState() {
    if (previewSrc && previewSrc.indexOf('blob:') === 0) URL.revokeObjectURL(previewSrc);
    pendingBlob = null;
    if (cropSource) { URL.revokeObjectURL(cropSource); cropSource = null; }
    $('photoFile').value = '';
  }

  function openEdit(item) {
    editingId = item ? item.id : null;
    $('editTitle').textContent = item ? 'Редактировать блюдо' : 'Новое блюдо';
    $('editError').hidden = true;
    resetPhotoState();
    imageUrl = item ? safeUrl(item.image_url) : null;
    previewSrc = imageUrl;
    $('fName').value = item ? item.name : '';
    $('fCat').value = item ? item.category : 'coffee';
    $('fPrice').value = item ? String(Number(item.price)) : '';
    $('fStatus').value = item ? item.status : 'active';
    $('fDiscount').value = item ? (item.discount_percent || 0) : 0;
    $('fShort').value = item ? item.short_desc : '';
    $('fInfo').value = item ? item.info : '';
    $('fEmoji').value = item ? item.emoji : '🍽️';
    $('fSort').value = item ? item.sort_order : (items.reduce((m, i) => Math.max(m, i.sort_order), 0) + 10);
    $('fG1').value = item ? safeColor(item.g1, '#3b2314') : '#3b2314';
    $('fG2').value = item ? safeColor(item.g2, '#8a5a3c') : '#8a5a3c';
    updatePreview();
    dlg.showModal();
    $('fName').focus();
  }

  $('addBtn').addEventListener('click', () => openEdit(null));
  $('editClose').addEventListener('click', () => dlg.close());
  $('editCancel').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', resetPhotoState);
  ['fG1', 'fG2', 'fEmoji'].forEach((id) => $(id).addEventListener('input', updatePreview));

  /* ===== Фото и кадрирование ===== */
  const cropDlg = $('cropDialog');
  const cropView = $('cropView');
  const OUT_W = 1200;
  const OUT_H = 600; // кадр 2:1, как область фото в окне блюда
  const crop = { img: null, url: null, fresh: false, applied: false, nw: 0, nh: 0, vw: 0, vh: 0, s0: 1, z: 1, ox: 0, oy: 0, pts: new Map(), pinch: 0 };
  let cropSource = null; // оригинал выбранного файла, чтобы можно было обрезать заново

  const cropScale = () => crop.s0 * crop.z;

  function renderCrop() {
    const s = cropScale();
    crop.ox = Math.min(0, Math.max(crop.vw - crop.nw * s, crop.ox));
    crop.oy = Math.min(0, Math.max(crop.vh - crop.nh * s, crop.oy));
    const im = $('cropImg');
    im.style.width = (crop.nw * s) + 'px';
    im.style.height = (crop.nh * s) + 'px';
    im.style.transform = 'translate(' + crop.ox + 'px,' + crop.oy + 'px)';
    $('cropZoom').value = String(crop.z);
  }

  // Меняет масштаб, удерживая точку (cx, cy) области на месте
  function setZoom(z, cx, cy) {
    z = Math.min(4, Math.max(1, z));
    const old = cropScale();
    const ix = (cx - crop.ox) / old;
    const iy = (cy - crop.oy) / old;
    crop.z = z;
    const s = cropScale();
    crop.ox = cx - ix * s;
    crop.oy = cy - iy * s;
    renderCrop();
  }

  function resetCrop() {
    crop.z = 1;
    crop.s0 = Math.max(crop.vw / crop.nw, crop.vh / crop.nh);
    crop.ox = (crop.vw - crop.nw * crop.s0) / 2;
    crop.oy = (crop.vh - crop.nh * crop.s0) / 2;
    renderCrop();
  }

  function loadImage(src, cors) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      if (cors) im.crossOrigin = 'anonymous';
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('Не удалось открыть изображение'));
      im.src = src;
    });
  }

  async function openCrop(src, cors) {
    const im = await loadImage(src, cors);
    crop.img = im;
    crop.url = src;
    crop.nw = im.naturalWidth;
    crop.nh = im.naturalHeight;
    crop.applied = false;
    $('cropImg').src = src;
    cropDlg.showModal();
    const r = cropView.getBoundingClientRect();
    crop.vw = r.width;
    crop.vh = r.height;
    resetCrop();
  }

  function ptrList() { return Array.from(crop.pts.values()); }
  function pinchDist() {
    const p = ptrList();
    return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  }

  cropView.addEventListener('pointerdown', (e) => {
    cropView.setPointerCapture(e.pointerId);
    crop.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    cropView.classList.add('drag');
    if (crop.pts.size === 2) crop.pinch = pinchDist();
  });
  cropView.addEventListener('pointermove', (e) => {
    if (!crop.pts.has(e.pointerId)) return;
    const prev = crop.pts.get(e.pointerId);
    const cur = { x: e.clientX, y: e.clientY };
    crop.pts.set(e.pointerId, cur);
    if (crop.pts.size === 1) {
      crop.ox += cur.x - prev.x;
      crop.oy += cur.y - prev.y;
      renderCrop();
    } else if (crop.pts.size === 2) {
      const d = pinchDist();
      if (crop.pinch) {
        const p = ptrList();
        const r = cropView.getBoundingClientRect();
        setZoom(crop.z * d / crop.pinch, (p[0].x + p[1].x) / 2 - r.left, (p[0].y + p[1].y) / 2 - r.top);
      }
      crop.pinch = d;
    }
  });
  function endPointer(e) {
    crop.pts.delete(e.pointerId);
    crop.pinch = 0;
    if (!crop.pts.size) cropView.classList.remove('drag');
  }
  cropView.addEventListener('pointerup', endPointer);
  cropView.addEventListener('pointercancel', endPointer);
  cropView.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = cropView.getBoundingClientRect();
    setZoom(crop.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  $('cropZoom').addEventListener('input', () => setZoom(parseFloat($('cropZoom').value), crop.vw / 2, crop.vh / 2));
  $('cropReset').addEventListener('click', resetCrop);
  $('cropCancel').addEventListener('click', () => cropDlg.close());
  $('cropClose').addEventListener('click', () => cropDlg.close());

  // Закрытие без «Применить»: свежевыбранный файл отбрасывается
  cropDlg.addEventListener('close', () => {
    if (!crop.applied && crop.fresh) {
      URL.revokeObjectURL(crop.url);
      $('photoFile').value = '';
    }
    crop.fresh = false;
    crop.pts.clear();
    cropView.classList.remove('drag');
  });

  $('cropApply').addEventListener('click', () => {
    const s = cropScale();
    const sw = Math.min(crop.nw, crop.vw / s);
    const sh = Math.min(crop.nh, crop.vh / s);
    const sx = Math.min(Math.max(0, -crop.ox / s), crop.nw - sw);
    const sy = Math.min(Math.max(0, -crop.oy / s), crop.nh - sh);
    const c = document.createElement('canvas');
    c.width = OUT_W;
    c.height = OUT_H;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(crop.img, sx, sy, sw, sh, 0, 0, OUT_W, OUT_H);
      c.toBlob((blob) => {
        if (!blob) { toast('Не удалось обработать фото', true); return; }
        if (previewSrc && previewSrc.indexOf('blob:') === 0) URL.revokeObjectURL(previewSrc);
        if (crop.fresh) {
          if (cropSource && cropSource !== crop.url) URL.revokeObjectURL(cropSource);
          cropSource = crop.url;
        }
        pendingBlob = blob;
        previewSrc = URL.createObjectURL(blob);
        crop.applied = true;
        updatePreview();
        cropDlg.close();
      }, 'image/jpeg', 0.88);
    } catch (e) {
      toast('Не удалось обрезать это фото. Загрузите его с компьютера заново', true);
    }
  });

  $('photoFile').addEventListener('change', async () => {
    const file = $('photoFile').files[0];
    if (!file) return;
    const err = $('editError');
    err.hidden = true;
    if (file.type.indexOf('image/') !== 0) {
      err.textContent = 'Выберите файл изображения';
      err.hidden = false;
      $('photoFile').value = '';
      return;
    }
    const url = URL.createObjectURL(file);
    crop.fresh = true;
    try {
      await openCrop(url, false);
    } catch (e) {
      crop.fresh = false;
      URL.revokeObjectURL(url);
      $('photoFile').value = '';
      err.textContent = e.message;
      err.hidden = false;
    }
  });

  $('photoCrop').addEventListener('click', async () => {
    const src = cropSource || imageUrl;
    if (!src) return;
    crop.fresh = false;
    try {
      await openCrop(src, !cropSource);
    } catch (e) {
      toast('Не удалось открыть фото. Загрузите его заново', true);
    }
  });

  $('photoRemove').addEventListener('click', () => {
    resetPhotoState();
    imageUrl = null;
    previewSrc = null;
    updatePreview();
  });

  async function uploadImage(blob) {
    const uid = window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2);
    const name = uid + '.jpg';
    await api('/storage/v1/object/menu-images/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=31536000' },
      body: blob
    });
    return BASE + '/storage/v1/object/public/menu-images/' + name;
  }

  /* ===== Сохранение ===== */
  $('editForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('editError');
    err.hidden = true;
    const name = $('fName').value.trim();
    const price = Number($('fPrice').value);
    if (!name) { err.textContent = 'Введите название'; err.hidden = false; return; }
    if ($('fPrice').value === '' || isNaN(price) || price < 0) { err.textContent = 'Введите корректную цену'; err.hidden = false; return; }

    const discount = Number($('fDiscount').value || 0);
    if (!Number.isInteger(discount) || discount < 0 || discount > 90) {
      err.textContent = 'Скидка: целое число от 0 до 90';
      err.hidden = false;
      return;
    }

    const btn = $('editSave');
    btn.disabled = true;
    btn.textContent = 'Сохранение…';
    try {
      let finalImage = imageUrl;
      if (pendingBlob) finalImage = await uploadImage(pendingBlob);
      const payload = {
        name: name,
        category: $('fCat').value,
        price: price,
        discount_percent: discount,
        status: $('fStatus').value,
        short_desc: $('fShort').value.trim(),
        info: $('fInfo').value.trim(),
        emoji: $('fEmoji').value.trim() || '🍽️',
        image_url: finalImage,
        g1: $('fG1').value,
        g2: $('fG2').value,
        sort_order: parseInt($('fSort').value, 10) || 0
      };
      if (editingId) {
        const rows = requireRows(await rest('menu_items?id=eq.' + editingId, 'PATCH', payload));
        const i = items.findIndex((x) => x.id === editingId);
        if (i > -1) items[i] = rows[0];
      } else {
        const rows = requireRows(await rest('menu_items', 'POST', payload));
        items.push(rows[0]);
      }
      sortItems();
      render();
      dlg.close();
      toast('Сохранено');
    } catch (ex) {
      err.textContent = errMsg(ex);
      err.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Сохранить';
    }
  });

  /* ===== Заказы ===== */
  const NEXT = { new: ['cooking', 'Принять в работу'], cooking: ['ready', 'Готов'], ready: ['done', 'Выдан клиенту'] };
  const ORDER_STATUS = { new: 'Новый', cooking: 'Готовится', ready: 'Готов', done: 'Выдан', cancelled: 'Отменён' };

  function fm(n) { return (Math.round(Number(n) * 100) / 100).toLocaleString('ru-RU') + ' ₽'; }
  function fmtPhone(d) {
    const s = String(d).replace(/\D/g, '');
    return s.length === 11 ? '+7 (' + s.slice(1, 4) + ') ' + s.slice(4, 7) + '-' + s.slice(7, 9) + '-' + s.slice(9) : '+' + s;
  }

  function updateOrdersBadge() {
    const n = orders.filter((o) => o.status === 'new').length;
    $('ordersBadge').textContent = String(n);
    $('ordersBadge').hidden = n === 0;
    document.title = (n ? '(' + n + ') ' : '') + 'Maison — админ-панель меню';
  }

  async function loadOrders(silent) {
    try {
      const rows = (await rest('orders?select=*,order_items(*)&order=created_at.desc&limit=150', 'GET')) || [];
      const newIds = rows.filter((o) => o.status === 'new').map((o) => o.id);
      if (knownNew && newIds.some((id) => !knownNew.has(id))) toast('🔔 Новый заказ!');
      knownNew = new Set(newIds);
      orders = rows;
      renderOrders();
      updateOrdersBadge();
    } catch (e) {
      if (!silent) toast(errMsg(e), true);
    }
  }

  async function setOrderStatus(o, status) {
    if (status === 'cancelled' && !(await askConfirm({
      title: 'Отменить заказ №' + o.number + '?',
      text: 'Списанные клиентом баллы вернутся на его счёт, а начисленные будут аннулированы.',
      okText: 'Отменить заказ',
      cancelText: 'Назад',
      danger: true
    }))) return;
    try {
      const rows = requireRows(await rest('orders?id=eq.' + o.id, 'PATCH', { status: status }));
      const i = orders.findIndex((x) => x.id === o.id);
      if (i > -1) orders[i] = Object.assign({}, orders[i], rows[0]);
      toast('Заказ №' + o.number + ': ' + ORDER_STATUS[status]);
    } catch (e) {
      toast(errMsg(e), true);
    }
    renderOrders();
    updateOrdersBadge();
  }

  function buildOrder(o) {
    const when = new Date(o.created_at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const delivery = o.fulfillment === 'delivery';

    const info = [
      el('a', { href: 'tel:+' + o.phone, text: o.customer_name + ' · ' + fmtPhone(o.phone) }),
      el('span', { text: delivery ? 'Доставка: ' + (o.address || '') : 'Самовывоз' })
    ];
    if (o.comment) info.push(el('span', { class: 'o-comment', text: '💬 ' + o.comment }));

    const lines = (o.order_items || []).map((i) =>
      el('li', {}, [el('span', { text: i.qty + ' × ' + i.name }), el('span', { text: fm(i.unit_price * i.qty) })]));

    const sums = [el('span', { text: 'Блюда: ' + fm(o.subtotal) })];
    if (Number(o.delivery_fee) > 0) sums.push(el('span', { text: 'Доставка: ' + fm(o.delivery_fee) }));
    if (o.points_used > 0) sums.push(el('span', { text: 'Оплачено баллами: ' + o.points_used + ' (−' + fm(o.points_discount) + ')' }));
    sums.push(el('span', {}, ['К оплате: ', el('b', { text: fm(o.total) })]));
    sums.push(el('span', {
      text: o.status === 'cancelled' ? 'Баллы возвращены клиенту'
        : o.points_credited ? 'Клиенту начислено баллов: ' + o.points_earned
        : 'Будет начислено после выдачи: ' + o.points_earned + ' баллов'
    }));

    const acts = [];
    if (NEXT[o.status]) {
      acts.push(el('button', { class: 'btn primary', type: 'button', text: NEXT[o.status][1], onclick: () => setOrderStatus(o, NEXT[o.status][0]) }));
    }
    if (o.status !== 'done' && o.status !== 'cancelled') {
      acts.push(el('button', { class: 'btn ghost danger', type: 'button', text: 'Отменить', onclick: () => setOrderStatus(o, 'cancelled') }));
    }

    const kids = [
      el('div', { class: 'o-head' }, [
        el('div', {}, [el('strong', { text: '№' + o.number }), el('small', { text: when })]),
        el('span', { class: 'o-pill ' + o.status, text: ORDER_STATUS[o.status] })
      ]),
      el('div', { class: 'o-info' }, info),
      el('ul', {}, lines),
      el('div', { class: 'o-sums' }, sums)
    ];
    if (acts.length) kids.push(el('div', { class: 'o-actions' }, acts));
    return el('div', { class: 'order o-' + o.status }, kids);
  }

  function renderOrders() {
    const f = $('orderFilter').value;
    const box = $('orders');
    box.textContent = '';
    const shown = orders.filter((o) =>
      f === '' ? true : f === 'active' ? ['new', 'cooking', 'ready'].indexOf(o.status) > -1 : o.status === f);
    if (!shown.length) {
      box.append(el('p', { class: 'empty-list', text: 'Заказов нет' }));
      return;
    }
    shown.forEach((o) => box.append(buildOrder(o)));
  }

  document.querySelectorAll('[data-view]').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
      $('menuPanel').hidden = b.dataset.view !== 'menu';
      $('ordersPanel').hidden = b.dataset.view !== 'orders';
      if (b.dataset.view === 'orders') loadOrders();
    });
  });
  $('orderFilter').addEventListener('input', renderOrders);
  $('ordersRefresh').addEventListener('click', () => loadOrders());

  /* ===== Старт ===== */
  (async function init() {
    if (!BASE || !KEY) { show('setup'); return; }
    if (!session) { show('login'); return; }
    try {
      await enterApp();
    } catch (e) {
      if (e.message !== 'not admin') show('login');
    }
  })();

})();

'use strict';

/* Корзина, вход по телефону, баллы и статусы заказов.
   Работает только если в js/config.js заполнены ключи Supabase. */
document.addEventListener('DOMContentLoaded', function () {

  const cfg = window.MAISON_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;

  const BASE = cfg.SUPABASE_URL.replace(/\/$/, '');
  const KEY = cfg.SUPABASE_ANON_KEY;
  const TOKEN_KEY = 'maison-customer-token';
  const CART_KEY = 'maison-cart';
  const FLOW = ['new', 'cooking', 'ready', 'done'];

  const $ = (id) => document.getElementById(id);
  const grid = $('grid');
  const drawer = $('drawer');
  const overlay = $('drawerOverlay');
  const cartView = $('cartView');
  const ordersView = $('ordersView');
  const authModal = $('authModal');

  /* ===== Состояние ===== */
  let settings = { point_value: 0.5, earn_percent: 5, max_redeem_percent: 100, delivery_fee: 0 };
  let token = store('get', TOKEN_KEY) || null;
  let cart = [];
  try { cart = JSON.parse(store('get', CART_KEY) || '[]'); } catch (e) { cart = []; }
  if (!Array.isArray(cart)) cart = [];
  let customer = null;
  let orders = [];
  let tab = 'cart';
  let drawerOpen = false;
  let comment = '';
  let usePoints = 0;
  let freshOrder = null;
  let authMode = 'login';
  let authTimer = null;
  let drawerTimer = null;
  let pollTimer = null;
  let toastTimer = null;

  /* ===== Утилиты ===== */
  function store(op, key, val) {
    try {
      if (op === 'get') return localStorage.getItem(key);
      if (op === 'set') localStorage.setItem(key, val);
      if (op === 'del') localStorage.removeItem(key);
    } catch (e) { /* хранилище недоступно */ }
    return null;
  }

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

  function money(n) {
    return (Math.round(Number(n) * 100) / 100).toLocaleString('ru-RU') + ' ₽';
  }

  function formatPhone(v) {
    let d = String(v).replace(/\D/g, '');
    if (!d) return '';
    if (d[0] === '8') d = '7' + d.slice(1);
    if (d[0] !== '7') d = '7' + d;
    d = d.slice(0, 11);
    let out = '+7';
    if (d.length > 1) out += ' (' + d.slice(1, 4);
    if (d.length >= 4) out += ')';
    if (d.length > 4) out += ' ' + d.slice(4, 7);
    if (d.length > 7) out += '-' + d.slice(7, 9);
    if (d.length > 9) out += '-' + d.slice(9, 11);
    return out;
  }

  function toast(msg) {
    let t = document.querySelector('.shop-toast');
    if (!t) {
      t = el('div', { class: 'shop-toast', role: 'status', 'aria-live': 'polite' });
      document.body.append(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  async function rpc(name, args) {
    const headers = { apikey: KEY, 'Content-Type': 'application/json' };
    if (KEY.indexOf('eyJ') === 0) headers.Authorization = 'Bearer ' + KEY;
    const res = await fetch(BASE + '/rest/v1/rpc/' + name, {
      method: 'POST', headers: headers, body: JSON.stringify(args || {})
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.message) || 'Ошибка ' + res.status);
      err.code = data && data.code;
      throw err;
    }
    return data;
  }

  /* ===== Корзина ===== */
  function saveCart() { store('set', CART_KEY, JSON.stringify(cart)); }

  function updateBadge() {
    const n = cart.reduce((s, l) => s + l.qty, 0);
    $('cartCount').textContent = String(n);
    $('cartCount').hidden = n === 0;
  }

  function menuLoaded() { return !!grid.querySelector('.card[data-id]'); }

  function cardById(id) { return grid.querySelector('.card[data-id="' + id + '"]'); }

  // Цены в корзине обновляются по актуальному меню; пропавшие блюда помечаются недоступными
  function isOff(l) {
    if (!menuLoaded()) return false;
    const c = cardById(l.id);
    return !c || c.dataset.status !== 'active';
  }

  function syncPrices() {
    if (!menuLoaded()) return;
    cart.forEach((l) => {
      const c = cardById(l.id);
      if (c && c.dataset.status === 'active') l.price = Number(c.dataset.final);
    });
    saveCart();
  }

  function addToCart(card) {
    if (!card || card.dataset.status !== 'active') return;
    const id = card.dataset.id;
    const line = cart.find((l) => l.id === id);
    if (line) line.qty = Math.min(line.qty + 1, 50);
    else cart.push({
      id: id,
      name: card.querySelector('h3').textContent,
      price: Number(card.dataset.final),
      qty: 1,
      emoji: card.dataset.emoji || '🍽️'
    });
    saveCart();
    updateBadge();
    toast('В корзине: ' + card.querySelector('h3').textContent);
    if (drawerOpen && tab === 'cart') renderCart();
  }

  function changeQty(id, d) {
    const l = cart.find((x) => x.id === id);
    if (!l) return;
    l.qty += d;
    if (l.qty <= 0) cart = cart.filter((x) => x.id !== id);
    if (l.qty > 50) l.qty = 50;
    saveCart();
    updateBadge();
    renderCart();
  }

  function removeLine(id) {
    cart = cart.filter((x) => x.id !== id);
    saveCart();
    updateBadge();
    renderCart();
  }

  function maxPoints(subtotal) {
    if (!customer) return 0;
    const byShare = Math.floor(Math.floor(subtotal * settings.max_redeem_percent / 100) / settings.point_value + 1e-9);
    return Math.max(0, Math.min(customer.points, byShare));
  }

  function totals() {
    const subtotal = cart.reduce((s, l) => (isOff(l) ? s : s + l.price * l.qty), 0);
    const fee = 0;
    usePoints = Math.max(0, Math.min(usePoints, maxPoints(subtotal)));
    const pdisc = usePoints * settings.point_value;
    const earn = Math.floor((subtotal - pdisc) * settings.earn_percent / 100 / settings.point_value + 1e-9);
    return { subtotal: subtotal, fee: fee, pdisc: pdisc, total: subtotal + fee - pdisc, earn: earn, maxPts: maxPoints(subtotal) };
  }

  function sumRow(label, value, cls) {
    return el('div', { class: 'sum-row' + (cls ? ' ' + cls : '') }, [el('span', { text: label }), el('span', { text: value })]);
  }

  function renderSummary() {
    const box = $('cartSummary');
    if (!box) return;
    const t = totals();
    box.textContent = '';
    box.append(sumRow('Блюда', money(t.subtotal)));
    if (usePoints > 0) box.append(sumRow('Оплачено баллами (' + usePoints + ')', '−' + money(t.pdisc), 'green'));
    box.append(sumRow('К оплате', money(t.total), 'total'));
    box.append(el('div', { class: 'sum-row green', text: (customer ? 'После выдачи заказа начислим ≈ ' : 'Войдите, чтобы получить ≈ ') + t.earn + ' баллов' }));
    const btn = $('submitBtn');
    if (btn) btn.textContent = customer ? 'Оформить заказ · ' + money(t.total) : 'Войти и оформить заказ';
  }

  function renderCart() {
    syncPrices();
    const v = cartView;
    v.textContent = '';
    if (!cart.length) {
      v.append(el('div', { class: 'd-empty' }, [
        el('p', { text: 'Корзина пуста. Добавьте блюда из меню.' }),
        el('button', { class: 'btn', type: 'button', text: 'Выбрать блюда', onclick: closeDrawer })
      ]));
      return;
    }

    const lines = el('div', {});
    lines.style.cssText = 'display:flex;flex-direction:column;gap:10px';
    cart.forEach((l) => {
      const off = isOff(l);
      lines.append(el('div', { class: 'line' + (off ? ' off' : '') }, [
        el('div', { class: 'em', text: l.emoji || '🍽️' }),
        el('div', {}, [
          el('strong', { text: l.name }),
          el('small', { class: off ? 'warn' : '', text: off ? 'Сейчас недоступно' : money(l.price) + ' × ' + l.qty + ' = ' + money(l.price * l.qty) })
        ]),
        off
          ? el('button', { class: 'btn ghost', type: 'button', text: 'Убрать', onclick: () => removeLine(l.id) })
          : el('div', { class: 'qty' }, [
              el('button', { type: 'button', 'aria-label': 'Меньше', text: '−', onclick: () => changeQty(l.id, -1) }),
              el('span', { text: String(l.qty) }),
              el('button', { type: 'button', 'aria-label': 'Больше', text: '+', onclick: () => changeQty(l.id, 1) })
            ])
      ]));
    });
    v.append(lines);

    v.append(el('p', { class: 'pickup-note' }, [
      el('b', { text: 'Самовывоз из кафе. ' }),
      'Мы сообщим, когда заказ будет готов: статус виден во вкладке «Мои заказы».'
    ]));

    const cm = el('textarea', { maxlength: '500', placeholder: 'Например: без сахара, позвонить у двери' });
    cm.value = comment;
    cm.addEventListener('input', () => { comment = cm.value; });
    v.append(el('label', { class: 'fld' }, ['Комментарий к заказу', cm]));

    // Баллы
    if (customer) {
      const t = totals();
      const inp = el('input', { type: 'number', min: '0', step: '1', 'aria-label': 'Сколько баллов списать' });
      inp.value = String(usePoints);
      inp.addEventListener('input', () => {
        usePoints = Math.max(0, parseInt(inp.value, 10) || 0);
        renderSummary();
      });
      inp.addEventListener('change', () => {
        totals();
        inp.value = String(usePoints);
        renderSummary();
      });
      v.append(el('div', { class: 'loyal' }, [
        el('p', { text: 'У вас ' + customer.points + ' баллов (≈ ' + money(customer.points * settings.point_value) + '). 1 балл = ' + money(settings.point_value) + '.' }),
        el('div', { class: 'pts-row' }, [
          inp,
          el('button', { class: 'btn ghost', type: 'button', text: 'Списать максимум', onclick: () => { usePoints = t.maxPts; renderCart(); } }),
          el('button', { class: 'btn ghost', type: 'button', text: '0', 'aria-label': 'Не списывать баллы', onclick: () => { usePoints = 0; renderCart(); } })
        ])
      ]));
    } else {
      v.append(el('div', { class: 'loyal' }, [
        el('p', { text: 'Войдите по номеру телефона: с каждого заказа вернём ' + settings.earn_percent + '% баллами, ими можно оплатить следующие заказы.' })
      ]));
    }

    v.append(el('div', { class: 'sum-box', id: 'cartSummary' }));
    v.append(el('p', { class: 'd-error', id: 'cartError', role: 'alert', hidden: '' }));
    v.append(el('button', { class: 'btn submit-btn', id: 'submitBtn', type: 'button', onclick: submitOrder }));
    renderSummary();
  }

  async function submitOrder() {
    const err = $('cartError');
    err.hidden = true;
    function fail(msg) { err.textContent = msg; err.hidden = false; }

    if (cart.some(isOff)) return fail('Уберите из корзины недоступные блюда');
    if (!customer) { openAuth('login'); return; }

    const btn = $('submitBtn');
    btn.disabled = true;
    btn.textContent = 'Отправляем…';
    try {
      const r = await rpc('place_order', {
        p_token: token,
        p_items: cart.map((l) => ({ id: l.id, qty: l.qty })),
        p_fulfillment: 'pickup',
        p_address: null,
        p_comment: comment.trim() || null,
        p_use_points: usePoints
      });
      cart = [];
      saveCart();
      updateBadge();
      usePoints = 0;
      comment = '';
      freshOrder = r.id;
      toast('Заказ №' + r.number + ' принят!');
      await loadMe();
      await loadOrders(true);
      setTab('orders');
    } catch (e) {
      if (e.code === '28000') { logout(true); openAuth('login'); }
      else { fail(e.message); renderSummary(); }
    } finally {
      const b = $('submitBtn');
      if (b) b.disabled = false;
    }
  }

  /* ===== Мои заказы ===== */
  function statusLabel(o) {
    const delivery = o.fulfillment === 'delivery';
    return {
      new: 'Принят', cooking: 'Готовится',
      ready: delivery ? 'Готов, скоро доставим' : 'Готов к выдаче',
      done: delivery ? 'Доставлен' : 'Выдан', cancelled: 'Отменён'
    }[o.status] || o.status;
  }

  function hasActive() {
    return orders.some((o) => o.status === 'new' || o.status === 'cooking' || o.status === 'ready');
  }

  function orderCard(o) {
    const delivery = o.fulfillment === 'delivery';
    const idx = FLOW.indexOf(o.status);
    const stepNames = ['Принят', 'Готовится', 'Готов', delivery ? 'Доставлен' : 'Выдан'];
    const when = new Date(o.created_at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

    const kids = [
      el('div', { class: 'ord-head' }, [
        el('div', {}, [el('strong', { text: 'Заказ №' + o.number }), el('small', { text: when })]),
        el('span', { class: 'pill-st ' + o.status, text: statusLabel(o) })
      ])
    ];
    if (o.status !== 'cancelled') {
      kids.push(el('div', { class: 'steps' }, stepNames.map((n, i) =>
        el('div', { class: 'step' + (i <= idx ? ' on' : '') }, [el('i'), n]))));
    }
    kids.push(el('ul', {}, o.items.map((i) =>
      el('li', {}, [el('span', { text: i.qty + ' × ' + i.name }), el('span', { text: money(i.unit_price * i.qty) })]))));

    const foot = [
      el('span', { text: delivery ? 'Доставка: ' + (o.address || '') : 'Самовывоз' })
    ];
    if (o.comment) foot.push(el('span', { text: 'Комментарий: ' + o.comment }));
    if (o.points_used > 0) foot.push(el('span', { text: 'Списано баллов: ' + o.points_used + ' (−' + money(o.points_discount) + ')' }));
    foot.push(el('span', {}, ['К оплате: ', el('b', { text: money(o.total) })]));
    if (o.status === 'cancelled') {
      if (o.points_used > 0) foot.push(el('span', { text: 'Списанные баллы возвращены на счёт' }));
    } else if (o.status === 'done' && o.points_credited) {
      foot.push(el('span', { text: 'Начислено баллов: ' + o.points_earned }));
    } else {
      foot.push(el('span', { text: 'Начислим после выдачи: ' + o.points_earned + ' баллов' }));
    }
    kids.push(el('div', { class: 'ord-foot' }, foot));

    return el('div', { class: 'ord' + (o.id === freshOrder ? ' fresh' : '') }, kids);
  }

  function renderOrders() {
    const v = ordersView;
    v.textContent = '';
    if (!customer) {
      v.append(el('div', { class: 'd-empty' }, [
        el('p', { text: 'Войдите, чтобы видеть свои заказы и баллы.' }),
        el('button', { class: 'btn', type: 'button', text: 'Войти', onclick: () => openAuth('login') }),
        el('button', { class: 'btn ghost', type: 'button', text: 'Регистрация', onclick: () => openAuth('register') })
      ]));
      return;
    }
    v.append(el('div', { class: 'profile' }, [
      el('div', {}, [el('strong', { text: customer.name }), el('small', { text: formatPhone(customer.phone) })]),
      el('div', { class: 'pts' }, [el('b', { text: String(customer.points) }), el('small', { text: 'баллов ≈ ' + money(customer.points * settings.point_value) })])
    ]));
    if (!orders.length) {
      v.append(el('div', { class: 'd-empty' }, [el('p', { text: 'Заказов пока нет.' })]));
    } else {
      orders.forEach((o) => v.append(orderCard(o)));
    }
    v.append(el('button', { class: 'btn ghost', type: 'button', text: 'Выйти из аккаунта', onclick: () => logout(false) }));
  }

  async function loadOrders(silent) {
    if (!token) return;
    try {
      const res = (await rpc('my_orders', { p_token: token })) || [];
      const prev = {};
      orders.forEach((o) => { prev[o.id] = o.status; });
      let pointsChanged = false;
      res.forEach((o) => {
        if (prev[o.id] && prev[o.id] !== o.status) {
          toast('Заказ №' + o.number + ': ' + statusLabel(o));
          if (o.status === 'done' || o.status === 'cancelled') pointsChanged = true;
        }
      });
      orders = res;
      updateNav();
      if (pointsChanged) await loadMe();
      if (drawerOpen && tab === 'orders') renderOrders();
    } catch (e) {
      if (e.code === '28000') logout(true);
      else if (!silent) toast(e.message);
    }
  }

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!token || document.hidden) return;
      if (hasActive() || drawerOpen) loadOrders(true);
    }, 15000);
  }

  /* ===== Аккаунт ===== */
  function updateNav() {
    $('accountLabel').textContent = customer ? customer.name.split(' ')[0] : 'Войти';
    $('accountDot').hidden = !(customer && hasActive());
  }

  async function loadMe() {
    if (!token) return;
    try {
      customer = await rpc('customer_me', { p_token: token });
      updateNav();
      if (drawerOpen) (tab === 'cart' ? renderCart() : renderOrders());
    } catch (e) {
      if (e.code === '28000') logout(true);
    }
  }

  function logout(silent) {
    if (token && !silent) rpc('customer_logout', { p_token: token }).catch(function () {});
    token = null;
    customer = null;
    orders = [];
    usePoints = 0;
    store('del', TOKEN_KEY);
    updateNav();
    if (drawerOpen) (tab === 'cart' ? renderCart() : renderOrders());
  }

  function onAuthSuccess(res) {
    token = res.token;
    customer = res.customer;
    store('set', TOKEN_KEY, token);
    closeAuth();
    updateNav();
    toast('Добро пожаловать, ' + customer.name + '!');
    loadOrders(true);
    startPolling();
    if (drawerOpen) (tab === 'cart' ? renderCart() : renderOrders());
  }

  function setAuthMode(mode) {
    authMode = mode;
    const reg = mode === 'register';
    document.querySelectorAll('.seg-btn[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    $('nameFld').hidden = !reg;
    $('authTitle').textContent = reg ? 'Регистрация' : 'Вход';
    $('authSubmit').textContent = reg ? 'Создать аккаунт' : 'Войти';
    $('authPass').setAttribute('autocomplete', reg ? 'new-password' : 'current-password');
    $('authError').hidden = true;
  }

  function openAuth(mode) {
    setAuthMode(mode || 'login');
    clearTimeout(authTimer);
    authModal.hidden = false;
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => {
      authModal.classList.add('open');
      $('authPhone').focus();
    });
  }

  function closeAuth() {
    authModal.classList.remove('open');
    if (!drawerOpen) document.body.classList.remove('modal-open');
    authTimer = setTimeout(() => { authModal.hidden = true; }, 350);
    $('authPass').value = '';
    $('authPass').type = 'password';
    $('authEye').textContent = 'Показать';
  }

  document.querySelectorAll('.seg-btn[data-mode]').forEach((b) => {
    b.addEventListener('click', () => setAuthMode(b.dataset.mode));
  });
  $('authPhone').addEventListener('input', (e) => { e.target.value = formatPhone(e.target.value); });
  $('authEye').addEventListener('click', () => {
    const p = $('authPass');
    const show = p.type === 'password';
    p.type = show ? 'text' : 'password';
    $('authEye').textContent = show ? 'Скрыть' : 'Показать';
    $('authEye').setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
  });
  $('authClose').addEventListener('click', closeAuth);
  authModal.addEventListener('click', (e) => { if (e.target === authModal) closeAuth(); });

  $('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('authError');
    err.hidden = true;
    function fail(msg) { err.textContent = msg; err.hidden = false; }

    const phone = $('authPhone').value;
    const pass = $('authPass').value;
    const name = $('authName').value.trim();
    if (phone.replace(/\D/g, '').length < 11) return fail('Введите номер телефона полностью');
    if (authMode === 'register' && name.length < 2) return fail('Введите имя');
    if (pass.length < 6) return fail('Пароль должен быть не короче 6 символов');

    const btn = $('authSubmit');
    btn.disabled = true;
    try {
      const res = authMode === 'register'
        ? await rpc('customer_register', { p_phone: phone, p_name: name, p_password: pass })
        : await rpc('customer_login', { p_phone: phone, p_password: pass });
      if (res && res.error) return fail(res.error);
      onAuthSuccess(res);
    } catch (ex) {
      if (/уже зарегистрирован/.test(ex.message)) {
        setAuthMode('login');
        fail('Этот номер уже зарегистрирован. Введите пароль, чтобы войти.');
      } else {
        fail(ex.message);
      }
    } finally {
      btn.disabled = false;
    }
  });

  /* ===== Панель корзины и заказов ===== */
  function setTab(t) {
    tab = t;
    document.querySelectorAll('.dtab').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    cartView.hidden = t !== 'cart';
    ordersView.hidden = t !== 'orders';
    if (t === 'cart') renderCart();
    else renderOrders();
  }

  function openDrawer(t) {
    clearTimeout(drawerTimer);
    drawerOpen = true;
    drawer.hidden = false;
    overlay.hidden = false;
    document.body.classList.add('modal-open');
    setTab(t);
    requestAnimationFrame(() => {
      drawer.classList.add('open');
      overlay.classList.add('open');
    });
    if (t === 'orders' || customer) loadOrders(true);
  }

  function closeDrawer() {
    drawerOpen = false;
    drawer.classList.remove('open');
    overlay.classList.remove('open');
    if (authModal.hidden) document.body.classList.remove('modal-open');
    drawerTimer = setTimeout(() => {
      drawer.hidden = true;
      overlay.hidden = true;
    }, 400);
  }

  document.querySelectorAll('.dtab').forEach((b) => {
    b.addEventListener('click', () => {
      setTab(b.dataset.tab);
      if (b.dataset.tab === 'orders') loadOrders(true);
    });
  });
  $('drawerClose').addEventListener('click', closeDrawer);
  overlay.addEventListener('click', closeDrawer);
  $('cartBtn').addEventListener('click', () => openDrawer('cart'));
  $('accountBtn').addEventListener('click', () => {
    if (customer) openDrawer('orders');
    else openAuth('login');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!authModal.hidden) closeAuth();
    else if (drawerOpen) closeDrawer();
  });

  /* ===== Добавление блюд ===== */
  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('.add-btn');
    if (!btn) return;
    addToCart(btn.closest('.card'));
    btn.classList.remove('pop');
    void btn.offsetWidth;
    btn.classList.add('pop');
  });

  $('modalAdd').addEventListener('click', () => {
    addToCart(cardById($('modal').dataset.itemId));
    $('modalClose').click();
  });

  document.addEventListener('maison:menu-rendered', () => {
    if (drawerOpen && tab === 'cart') renderCart();
  });

  /* ===== Старт ===== */
  $('accountBtn').hidden = false;
  $('cartBtn').hidden = false;
  updateBadge();
  updateNav();

  rpc('loyalty_settings').then((s) => {
    if (s) settings = Object.assign(settings, s);
    const hint = document.querySelector('.auth-hint');
    if (hint) {
      hint.textContent = 'С каждого заказа возвращаем ' + settings.earn_percent + '% баллами. 1 балл = ' +
        money(settings.point_value) + ', баллами можно оплатить следующие заказы.';
    }
    if (drawerOpen) (tab === 'cart' ? renderCart() : renderOrders());
  }).catch(function () { /* останутся значения по умолчанию */ });

  if (token) {
    loadMe().then(() => loadOrders(true));
    startPolling();
  }
});

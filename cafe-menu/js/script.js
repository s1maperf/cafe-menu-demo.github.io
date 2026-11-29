'use strict';

document.addEventListener('DOMContentLoaded', function () {

  var catNames = {
    coffee: 'Кофе', drinks: 'Напитки', breakfast: 'Завтраки',
    desserts: 'Десерты', mains: 'Основные блюда'
  };
  var statusLabels = { stop: 'Стоп-лист', soon: 'Скоро в продаже' };
  var statusLong = { stop: 'Временно нет в наличии', soon: 'Скоро в продаже' };

  /* ===== 1. ТЕМА + localStorage ===== */
  var root = document.documentElement;
  var themeBtn = document.getElementById('themeToggle');

  function setTheme(theme) {
    root.setAttribute('data-theme', theme);
    try { localStorage.setItem('maison-theme', theme); } catch (e) {}
  }
  themeBtn.addEventListener('click', function () {
    setTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });

  /* ===== 2. SCROLL-REVEAL ===== */
  var revealObserver = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      var el = entry.target;
      el.classList.add('visible');
      revealObserver.unobserve(el);
      // Сбрасываем задержку, чтобы она не мешала hover-анимации
      setTimeout(function () { el.style.transitionDelay = ''; }, 1200);
    });
  }, { threshold: 0.12 });

  function observeReveal(el) {
    var siblings = el.parentElement.querySelectorAll(':scope > .reveal');
    var index = Array.prototype.indexOf.call(siblings, el);
    el.style.transitionDelay = (Math.min(index, 8) * 0.07) + 's';
    revealObserver.observe(el);
  }
  document.querySelectorAll('.reveal').forEach(observeReveal);

  /* ===== 3. ФИЛЬТРАЦИЯ КАРТОЧЕК ===== */
  var grid = document.getElementById('grid');
  var pills = document.querySelectorAll('.pill');
  var currentFilter = 'all';
  var filterTimer = null;

  function getCards() {
    return Array.prototype.slice.call(grid.querySelectorAll('.card'));
  }

  function applyFilter(cat) {
    currentFilter = cat;
    pills.forEach(function (p) {
      p.classList.toggle('active', p.dataset.filter === cat);
    });
    getCards().forEach(function (c) {
      c.classList.add('out');
      c.style.transitionDelay = '0s';
    });
    clearTimeout(filterTimer);
    filterTimer = setTimeout(function () {
      var shown = [];
      getCards().forEach(function (c) {
        var match = cat === 'all' || c.dataset.cat === cat;
        c.hidden = !match;
        if (match) shown.push(c);
      });
      requestAnimationFrame(function () {
        shown.forEach(function (c, i) {
          c.style.transitionDelay = (i * 0.04) + 's';
          c.classList.remove('out');
        });
      });
    }, 280);
  }

  pills.forEach(function (p) {
    p.addEventListener('click', function () { applyFilter(p.dataset.filter); });
  });
  document.querySelectorAll('[data-filter-link]').forEach(function (a) {
    a.addEventListener('click', function () { applyFilter(a.dataset.filterLink); });
  });

  /* ===== 4. МЕНЮ ИЗ SUPABASE ===== */
  function safeColor(value, fallback) {
    return /^#[0-9a-f]{3,8}$/i.test(value || '') ? value : fallback;
  }
  function formatPrice(value) {
    return Number(value).toLocaleString('ru-RU') + ' ₽';
  }

  function fillThumb(thumb, item) {
    thumb.textContent = '';
    if (item.image_url && /^https?:\/\//i.test(item.image_url)) {
      var img = document.createElement('img');
      img.src = item.image_url;
      img.alt = '';
      img.loading = 'lazy';
      thumb.appendChild(img);
    } else {
      thumb.textContent = item.emoji || '🍽️';
    }
  }

  function buildCard(item) {
    var card = document.createElement('article');
    card.className = 'card reveal' + (item.status && item.status !== 'active' ? ' is-' + item.status : '');
    card.dataset.cat = item.category;
    card.dataset.info = item.info || '';
    card.dataset.status = item.status || 'active';
    card.dataset.id = item.id;
    card.dataset.emoji = item.emoji || '🍽️';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-haspopup', 'dialog');

    var thumb = document.createElement('div');
    thumb.className = 'thumb';
    thumb.style.setProperty('--g1', safeColor(item.g1, '#3b2314'));
    thumb.style.setProperty('--g2', safeColor(item.g2, '#8a5a3c'));
    thumb.setAttribute('role', 'img');
    thumb.setAttribute('aria-label', item.name);
    fillThumb(thumb, item);

    var body = document.createElement('div');
    body.className = 'body';
    var title = document.createElement('h3');
    title.textContent = item.name;
    var desc = document.createElement('p');
    desc.textContent = item.short_desc || '';
    var row = document.createElement('div');
    row.className = 'card-row';
    var disc = parseInt(item.discount_percent, 10) || 0;
    var finalPrice = disc > 0 ? Math.round(Number(item.price) * (100 - disc) / 100) : item.price;
    var priceBox = document.createElement('div');
    priceBox.className = 'price-box';
    if (disc > 0) {
      var old = document.createElement('span');
      old.className = 'price-old';
      old.textContent = formatPrice(item.price);
      priceBox.appendChild(old);
      card.dataset.old = formatPrice(item.price);
      card.dataset.discount = String(disc);
      card.classList.add('has-sale');
    }
    var price = document.createElement('span');
    price.className = 'price';
    price.textContent = formatPrice(finalPrice);
    priceBox.appendChild(price);
    row.appendChild(priceBox);
    card.dataset.final = String(finalPrice);
    if (!item.status || item.status === 'active') {
      var add = document.createElement('button');
      add.type = 'button';
      add.className = 'add-btn';
      add.setAttribute('aria-label', 'Добавить в корзину: ' + item.name);
      add.textContent = '+';
      row.appendChild(add);
    }
    if (statusLabels[item.status]) {
      var badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = statusLabels[item.status];
      row.appendChild(badge);
    }
    body.appendChild(title);
    body.appendChild(desc);
    body.appendChild(row);
    card.appendChild(thumb);
    card.appendChild(body);
    if (disc > 0) {
      var tag = document.createElement('span');
      tag.className = 'sale-tag';
      tag.textContent = '-' + disc + '%';
      card.appendChild(tag);
    }
    return card;
  }

  function renderMenu(items) {
    grid.textContent = '';
    if (!items.length) {
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'Меню скоро обновится.';
      grid.appendChild(empty);
    }
    items.forEach(function (item) {
      var card = buildCard(item);
      card.hidden = currentFilter !== 'all' && card.dataset.cat !== currentFilter;
      grid.appendChild(card);
      observeReveal(card);
    });
    var stat = document.getElementById('statItems');
    if (stat) stat.dataset.count = String(items.length);
    document.dispatchEvent(new CustomEvent('maison:menu-rendered'));
  }

  function loadMenu() {
    var cfg = window.MAISON_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;
    var url = cfg.SUPABASE_URL.replace(/\/$/, '') +
      '/rest/v1/menu_items?select=*&status=neq.hidden&order=sort_order.asc,created_at.asc';
    var headers = { apikey: cfg.SUPABASE_ANON_KEY };
    if (cfg.SUPABASE_ANON_KEY.indexOf('eyJ') === 0) headers.Authorization = 'Bearer ' + cfg.SUPABASE_ANON_KEY;
    fetch(url, { headers: headers })
      .then(function (r) {
        if (!r.ok) throw new Error('menu request failed');
        return r.json();
      })
      .then(function (items) {
        if (Array.isArray(items)) renderMenu(items);
      })
      .catch(function () { /* при ошибке остаётся статичное меню из index.html */ });
  }
  loadMenu();

  /* ===== 5. СЧЁТЧИКИ ===== */
  function animateCount(el) {
    var target = parseInt(el.dataset.count, 10);
    var duration = 1800;
    var start = null;
    function step(ts) {
      if (start === null) start = ts;
      var p = Math.min((ts - start) / duration, 1);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(target * eased).toLocaleString('ru-RU');
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  var countObserver = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      animateCount(entry.target);
      countObserver.unobserve(entry.target);
    });
  }, { threshold: 0.6 });

  document.querySelectorAll('[data-count]').forEach(function (el) {
    countObserver.observe(el);
  });

  /* ===== 6. ПАРАЛЛАКС (скролл + мышь) через rAF ===== */
  var scene = document.getElementById('scene');
  var tilt = document.getElementById('tilt');
  var toTop = document.getElementById('toTop');
  var state = { scrollY: window.scrollY || 0, mx: 0, my: 0, ticking: false };

  var bg = document.getElementById('bg');

  function render() {
    // Фон: чем дальше прокрутка от героя, тем сильнее размытие и затемнение
    var p = Math.min(state.scrollY / (window.innerHeight * 0.9), 1);
    bg.style.setProperty('--bg-blur', (p * 22).toFixed(1) + 'px');
    bg.style.setProperty('--bg-shade', (p * 0.88).toFixed(3));
    scene.style.transform = 'translate3d(0,' + (state.scrollY * 0.18).toFixed(1) + 'px,0)';
    tilt.style.transform =
      'rotateX(' + (-state.my * 15).toFixed(2) + 'deg) rotateY(' + (state.mx * 15).toFixed(2) + 'deg)';
    toTop.classList.toggle('show', state.scrollY > 600);
    state.ticking = false;
  }
  function requestRender() {
    if (!state.ticking) {
      state.ticking = true;
      requestAnimationFrame(render);
    }
  }

  window.addEventListener('scroll', function () {
    state.scrollY = window.scrollY;
    requestRender();
  }, { passive: true });

  window.addEventListener('resize', requestRender, { passive: true });

  window.addEventListener('mousemove', function (e) {
    state.mx = (e.clientX / window.innerWidth - 0.5) * 2;
    state.my = (e.clientY / window.innerHeight - 0.5) * 2;
    requestRender();
  }, { passive: true });

  toTop.addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  /* ===== 7. МОДАЛЬНОЕ ОКНО ТОВАРА ===== */
  var modal = document.getElementById('modal');
  var modalThumb = document.getElementById('modalThumb');
  var modalCat = document.getElementById('modalCat');
  var modalStatus = document.getElementById('modalStatus');
  var modalTitle = document.getElementById('modalTitle');
  var modalShort = document.getElementById('modalShort');
  var modalInfo = document.getElementById('modalInfo');
  var modalPrice = document.getElementById('modalPrice');
  var modalOld = document.getElementById('modalOld');
  var modalSale = document.getElementById('modalSale');
  var modalAdd = document.getElementById('modalAdd');
  var modalOk = document.getElementById('modalOk');
  var lastFocus = null;
  var closeTimer = null;

  function openModal(card) {
    var thumb = card.querySelector('.thumb');
    var status = card.dataset.status || 'active';
    lastFocus = card;

    modalThumb.textContent = '';
    Array.prototype.forEach.call(thumb.childNodes, function (n) {
      modalThumb.appendChild(n.cloneNode(true));
    });
    modalThumb.style.setProperty('--g1', thumb.style.getPropertyValue('--g1'));
    modalThumb.style.setProperty('--g2', thumb.style.getPropertyValue('--g2'));
    modalThumb.setAttribute('aria-label', thumb.getAttribute('aria-label'));

    modalCat.textContent = catNames[card.dataset.cat] || '';
    modalStatus.hidden = !statusLong[status];
    modalStatus.className = 'modal-status ' + status;
    modalStatus.textContent = statusLong[status] || '';
    modalTitle.textContent = card.querySelector('h3').textContent;
    modalShort.textContent = card.querySelector('.body p').textContent;
    modalInfo.textContent = card.dataset.info || '';
    modalPrice.textContent = card.querySelector('.price').textContent;
    modalOld.hidden = !card.dataset.old;
    modalOld.textContent = card.dataset.old || '';
    modalSale.hidden = !card.dataset.discount;
    modalSale.textContent = card.dataset.discount ? '-' + card.dataset.discount + '%' : '';
    var canAdd = !!card.dataset.id && status === 'active';
    modal.dataset.itemId = card.dataset.id || '';
    modalAdd.hidden = !canAdd;
    modalOk.textContent = canAdd ? 'Закрыть' : 'Отлично';
    modalOk.classList.toggle('ghost', canAdd);

    clearTimeout(closeTimer);
    modal.hidden = false;
    document.body.classList.add('modal-open');
    requestAnimationFrame(function () {
      modal.classList.add('open');
      document.getElementById('modalClose').focus();
    });
  }

  function closeModal() {
    modal.classList.remove('open');
    document.body.classList.remove('modal-open');
    closeTimer = setTimeout(function () { modal.hidden = true; }, 350);
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  // Делегирование: работает и для карточек, добавленных из Supabase
  grid.addEventListener('click', function (e) {
    if (e.target.closest('.add-btn')) return;
    var card = e.target.closest('.card');
    if (card) openModal(card);
  });
  grid.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('.add-btn')) return;
    var card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    openModal(card);
  });
  document.getElementById('modalClose').addEventListener('click', closeModal);
  document.getElementById('modalOk').addEventListener('click', closeModal);
  modal.addEventListener('click', function (e) {
    if (e.target === modal) closeModal();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modal.hidden) closeModal();
  });

  render();
});

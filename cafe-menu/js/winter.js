'use strict';

/* Зимняя тема: с 1 декабря по конец февраля (до 1 марта).
   Для проверки в другое время года откройте сайт с ?winter=1, чтобы выключить — ?winter=0 */
(function () {
  var params = new URLSearchParams(window.location.search);
  var month = new Date().getMonth(); // 11 = декабрь, 0 = январь, 1 = февраль
  var isWinter = month === 11 || month === 0 || month === 1;
  if (params.get('winter') === '1') isWinter = true;
  if (params.get('winter') === '0') isWinter = false;
  if (!isWinter) return;

  var root = document.documentElement;
  root.classList.add('winter');

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) return; // без анимации снега для тех, кто её отключил в системе

  /* ===== Снегопад на canvas ===== */
  var canvas = document.createElement('canvas');
  canvas.className = 'snow';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);
  var ctx = canvas.getContext('2d');
  var flakes = [];
  var w = 0;
  var h = 0;
  var dpr = Math.min(window.devicePixelRatio || 1, 2);

  function makeFlake(randomY) {
    return {
      x: Math.random() * w,
      y: randomY ? Math.random() * h : -10,
      r: 0.8 + Math.random() * 1.9,
      v: 0.35 + Math.random() * 0.9,
      phase: Math.random() * Math.PI * 2,
      sway: 0.3 + Math.random() * 0.7,
      a: 0.45 + Math.random() * 0.45
    };
  }

  function resize() {
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var count = Math.min(80, Math.round(w / 18));
    while (flakes.length < count) flakes.push(makeFlake(true));
    flakes.length = count;
  }

  function frame(t) {
    ctx.clearRect(0, 0, w, h);
    var light = root.getAttribute('data-theme') === 'light';
    var rgb = light ? '110,150,200' : '255,255,255';
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.y += f.v;
      f.x += Math.sin(t / 1400 + f.phase) * f.sway * 0.5;
      if (f.y > h + 10) flakes[i] = makeFlake(false);
      else if (f.x > w + 10) f.x = -10;
      else if (f.x < -10) f.x = w + 10;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(' + rgb + ',' + f.a + ')';
      ctx.fill();
    }
    requestAnimationFrame(frame);
  }

  resize();
  window.addEventListener('resize', resize, { passive: true });
  requestAnimationFrame(frame);
})();

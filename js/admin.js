/* =========================================
   LAS VEGAS SOCCER LEAGUE — Roster page

   Reads /api/players. Until that endpoint exists it falls back to
   js/sample-roster.js and says so on screen.
   ========================================= */

'use strict';

(function () {
  const CFG = window.LVSL_CONFIG || {};
  const DIVISIONS = CFG.divisions || [];
  const $ = (id) => document.getElementById(id);

  let players = [];
  let usingSample = false;
  let activeDivision = 'all';
  let activeTeam = '';               // 'division||TEAM' from the team picker, '' = all

  // Left over from when sign-up included an online payment: a row that never
  // finished paying. None are created any more, but any old one stays off the roster.
  const isPending = (p) => p.status === 'pending';

  /* ---------- small helpers ---------- */
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function age(dob) {
    const d = new Date(dob + 'T00:00:00');
    if (isNaN(d)) return '';
    const now = new Date();
    let a = now.getFullYear() - d.getFullYear();
    const m = now.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < d.getDate())) a--;
    return a;
  }

  const isMinor = (p) => { const a = age(p.dob); return a !== '' && a < (CFG.minorAge || 18); };

  const phoneFmt = (s) => {
    const d = String(s || '').replace(/\D/g, '').slice(-10);
    return d.length === 10 ? d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6) : (s || '');
  };

  const dateFmt = (iso) => {
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  /* ---------- player photos ----------
     The roster has hundreds of photos and each one is a database read. Asking
     for all of them at once took the database down (2026-12-17), so they load
     a few at a time, and only the ones on or near the screen: a photo scrolled
     past before its turn is skipped. Each is kept until sign-out, so searching
     or printing does not ask for it again. */
  const PHOTOS_AT_ONCE = 4;
  const PHOTO_WAIT_MS = 25_000;
  const photoCache = new Map();      // url -> Promise of a blob: url
  const photoQueue = [];             // asked for by name: printing, a player's panel
  const onScreen = new Set();        // roster <img>s near the screen, waiting their turn
  let photosBusy = 0;

  async function fetchPhoto(url) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), PHOTO_WAIT_MS);
    try {
      const res = await fetch(url, { signal: stop.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return URL.createObjectURL(await res.blob());
    } finally { clearTimeout(timer); }
  }

  function nextPhoto() {
    while (photosBusy < PHOTOS_AT_ONCE) {
      if (!photoQueue.length) {
        const img = onScreen.values().next().value;
        if (!img) return;
        onScreen.delete(img);
        nearScreen.unobserve(img);
        fillPhoto(img);              // joins the queue, unless it was kept
        continue;
      }
      const job = photoQueue.shift();
      photosBusy++;
      fetchPhoto(job.url).then(job.resolve, job.reject).finally(() => { photosBusy--; nextPhoto(); });
    }
  }

  function loadPhoto(url) {
    if (!url.startsWith('/api/')) return Promise.resolve(url);   // the sample roster's drawings
    if (!photoCache.has(url)) {
      const wait = new Promise((resolve, reject) => { photoQueue.push({ url, resolve, reject }); });
      wait.catch(() => { if (photoCache.get(url) === wait) photoCache.delete(url); });   // can be asked for again
      photoCache.set(url, wait);
      nextPhoto();
    }
    return photoCache.get(url);
  }

  function forgetPhotos() {
    onScreen.clear();
    photoQueue.splice(0).forEach((job) => job.reject(new Error('signed out')));
    photoCache.forEach((wait) => wait.then((u) => URL.revokeObjectURL(u), () => {}));
    photoCache.clear();
  }

  // <img data-photo="…"> gets its picture from here. A failed one stays blank.
  const fillPhoto = (img) => loadPhoto(img.dataset.photo).then((u) => { img.src = u; }, () => {});

  const nearScreen = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
        entries.forEach((en) => { if (en.isIntersecting) onScreen.add(en.target); else onScreen.delete(en.target); });
        nextPhoto();
      }, { rootMargin: '300px' })
    : null;

  const photosIn = (box) => box.querySelectorAll('img[data-photo]')
    .forEach((img) => { if (nearScreen) nearScreen.observe(img); else fillPhoto(img); });

  const payLabel = (m) => ({
    cash: 'Efectivo', zelle: 'Zelle', stripe: 'Tarjeta', other: 'Otro',
  }[m] || m);

  const divisionLabel = (id) => {
    const d = DIVISIONS.find((x) => x.id === id);
    return d ? d.es : id;
  };

  /* ---------- sign in ---------- */
  function showGate(msg) {
    $('gate').hidden = false;
    ['admHead', 'admSwitch', 'admMain', 'gmMain', 'tbMain'].forEach((id) => { $(id).hidden = true; });
    if (msg) { $('gateErr').textContent = msg; $('gateErr').hidden = false; }
    $('gatePass').focus();
  }

  function showRoster() {
    $('gate').hidden = true;
    $('admHead').hidden = false;
    $('admSwitch').hidden = false;
    setPanel(firstPanel());
  }

  /* ---------- Jugadores | Partidos | Tabla ----------
     One page, one password. The games tab lives in js/admin-partidos.js and
     the standings tab in js/admin-tabla.js; both reload every time they open. ?tab=partidos (where the old
     /admin-partidos link now lands) opens it directly; otherwise the coach
     gets whichever tab he used last. */
  const KEY_PANEL = 'lvsl-admin-panel';
  const PANELS = ['jugadores', 'partidos', 'tabla'];

  function firstPanel() {
    const asked = new URLSearchParams(location.search).get('tab');
    if (PANELS.includes(asked)) return asked;
    try { const last = localStorage.getItem(KEY_PANEL); if (PANELS.includes(last)) return last; } catch (e) { /* private mode */ }
    return 'jugadores';
  }

  function setPanel(name) {
    const games = name === 'partidos';
    const tabla = name === 'tabla';
    $('admMain').hidden = games || tabla;
    $('gmMain').hidden = !games;
    $('tbMain').hidden = !tabla;
    $('plActions').hidden = games || tabla;
    $('gmActions').hidden = !games;
    $('tbActions').hidden = !tabla;
    $('admSwitch').querySelectorAll('[data-panel]').forEach((b) => {
      const on = b.dataset.panel === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    try { localStorage.setItem(KEY_PANEL, name); } catch (e) { /* private mode */ }
    if (games && window.LVSL_GAMES) window.LVSL_GAMES.show();
    if (tabla && window.LVSL_TABLA) window.LVSL_TABLA.show();
  }

  $('admSwitch').addEventListener('click', (e) => {
    const b = e.target.closest('[data-panel]');
    if (b) setPanel(b.dataset.panel);
  });

  window.LVSL_ADMIN = { showGate };

  $('gateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('gateErr').hidden = true;
    $('gateBtn').disabled = true;
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: $('gatePass').value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { showGate(data.message || 'Contraseña incorrecta.'); return; }
      $('gatePass').value = '';
      showRoster();
      await load();
    } catch (err) {
      showGate('No se pudo conectar. Inténtalo otra vez.');
    } finally {
      $('gateBtn').disabled = false;
    }
  });

  document.querySelectorAll('[data-signout]').forEach((b) => b.addEventListener('click', async () => {
    try { await fetch('/api/login', { method: 'DELETE' }); } catch (e) { /* sign out anyway */ }
    players = [];
    forgetPhotos();
    showGate('');
    $('gateErr').hidden = true;
  }));

  /* ---------- load ---------- */
  async function load() {
    try {
      const res = await fetch('/api/players', { headers: { Accept: 'application/json' } });
      if (res.status === 401) { showGate(''); return; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      players = Array.isArray(data) ? data : (data.players || []);
      usingSample = false;
      $('sampleBanner').hidden = true;
    } catch (e) {
      // No API yet (or it is down): fall back to the invented roster and say so.
      players = (window.LVSL_SAMPLE_ROSTER || []).slice();
      usingSample = true;
      $('sampleBanner').hidden = false;
    }
    render();
  }

  /* Ask the server whether this browser already holds a session. If there is
     no API at all — the site as it stands today — skip the gate and show the
     sample roster, so the page can still be reviewed. */
  async function start() {
    let state = null;
    try {
      const res = await fetch('/api/login', { headers: { Accept: 'application/json' } });
      if (res.ok) state = await res.json();
    } catch (e) { /* no API deployed */ }

    if (!state || !state.configured) { showRoster(); await load(); return; }
    if (state.signedIn) { showRoster(); await load(); return; }
    showGate('');
  }

  /* ---------- filtering ---------- */
  function matches(p, q) {
    if (!q) return true;
    const hay = [p.name, p.team, p.phone, p.email, phoneFmt(p.phone)].join(' ').toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  function visible() {
    const q = $('search').value.trim().toLowerCase();
    const minorsOnly = $('minorsOnly').checked;

    return players.filter((p) => {
      if (isPending(p)) return false;                    // not a member yet
      if (activeDivision !== 'all' && p.division !== activeDivision) return false;
      if (activeTeam && p.division + '||' + p.team !== activeTeam) return false;
      if (minorsOnly && !isMinor(p)) return false;
      return matches(p, q);
    });
  }

  /* ---------- summary ---------- */
  function renderStats(list) {
    const teams = new Set(list.map((p) => p.team));
    const minors = list.filter(isMinor).length;
    const week = Date.now() - 7 * 864e5;
    const fresh = list.filter((p) => Date.parse(p.createdAt) >= week).length;

    // Everyone in this list completed registration, so there is nothing to
    // mark paid. What is worth watching is who still owes a photo or an ID.
    const tiles = [
      { n: list.length, l: 'Jugadores' },
      { n: teams.size,  l: 'Equipos' },
      { n: fresh,       l: 'Nuevos esta semana' },
      { n: minors,      l: 'Menores de edad', tone: minors ? 'note' : '' },
    ];

    const noPhoto = list.filter((p) => !p.photo).length;
    if (noPhoto) tiles.push({ n: noPhoto, l: 'Sin foto', tone: 'warn' });

    const noId = list.filter((p) => !p.idPhoto).length;
    if (noId) tiles.push({ n: noId, l: 'Sin ID', tone: 'warn' });

    $('stats').innerHTML = tiles.map((t) =>
      '<div class="adm-stat' + (t.tone ? ' is-' + t.tone : '') + '">' +
        '<span class="adm-stat-n">' + t.n + '</span>' +
        '<span class="adm-stat-l">' + esc(t.l) + '</span>' +
      '</div>').join('');
  }

  /* ---------- division tabs ---------- */
  function renderTabs() {
    const members = players.filter((p) => !isPending(p));
    const counts = { all: members.length };
    DIVISIONS.forEach((d) => { counts[d.id] = members.filter((p) => p.division === d.id).length; });

    const tabs = [{ id: 'all', label: 'Todas' }]
      .concat(DIVISIONS.map((d) => ({ id: d.id, label: d.es })));

    $('divTabs').innerHTML = tabs.map((t) =>
      '<button type="button" role="tab" class="adm-tab' + (t.id === activeDivision ? ' active' : '') +
      '" data-div="' + esc(t.id) + '" aria-selected="' + (t.id === activeDivision) + '">' +
        esc(t.label) + '<span class="adm-tab-n">' + (counts[t.id] || 0) + '</span>' +
      '</button>').join('');

    $('divTabs').querySelectorAll('.adm-tab').forEach((b) => {
      b.addEventListener('click', () => { activeDivision = b.dataset.div; render(); });
    });
  }

  /* ---------- team picker ----------
     Lists the teams that have players in the current division. Picking one
     shows only that team, with a bar to print all of its credentials. */
  function renderTeamPick() {
    const keys = new Set(players
      .filter((p) => !isPending(p) && (activeDivision === 'all' || p.division === activeDivision))
      .map((p) => p.division + '||' + p.team));
    if (activeTeam && !keys.has(activeTeam)) activeTeam = '';

    const opts = [...keys].sort((a, b) => a.split('||')[1].localeCompare(b.split('||')[1], 'es') || a.localeCompare(b));
    $('teamPick').innerHTML = '<option value="">Todos los equipos</option>' + opts.map((k) => {
      const [div, team] = k.split('||');
      // With every division showing, the same club can appear twice (SANTOS…).
      const label = activeDivision === 'all' ? team + ' · ' + divisionLabel(div) : team;
      return '<option value="' + esc(k) + '"' + (k === activeTeam ? ' selected' : '') + '>' + esc(label) + '</option>';
    }).join('');
  }

  function renderTeamBar(list) {
    $('teamBar').hidden = !activeTeam;
    if (!activeTeam) return;
    const [div, team] = activeTeam.split('||');
    const withPhoto = list.filter((p) => p.photo).length;
    $('teamBarName').textContent = team;
    $('teamBarInfo').textContent = divisionLabel(div) + ' · ' + list.length + ' jugador' + (list.length === 1 ? '' : 'es') +
      (withPhoto < list.length ? ' · ' + (list.length - withPhoto) + ' sin foto' : '');
    $('teamBarPrint').disabled = !withPhoto;
  }

  $('teamPick').addEventListener('change', () => { activeTeam = $('teamPick').value; render(); });
  $('teamBarPrint').addEventListener('click', () => openPrint(visible()));

  /* ---------- roster, grouped by team ---------- */
  function renderRoster(list) {
    const groups = new Map();
    list.forEach((p) => {
      const key = p.division + '||' + p.team;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    });

    const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], 'es'));

    // "No matches" and "nobody has registered yet" are different situations,
    // and the second is what the coach sees on day one.
    const box = $('empty');
    box.hidden = list.length > 0;
    if (!list.length) {
      const searching = $('search').value.trim() || $('minorsOnly').checked;
      const anyone = players.some((x) => !isPending(x));
      // If the list is empty and nothing was typed, the only way players can
      // exist is that they are all in another division.
      box.innerHTML = searching
        ? 'Nadie coincide con esa búsqueda.'
        : anyone
          ? 'Todavía no hay jugadores en esta división.'
          : '<strong>Todavía no se ha registrado nadie.</strong><br>' +
            'Los jugadores van a aparecer aquí, agrupados por equipo, en cuanto llenen ' +
            'el formulario en lvsl.futbol/registro';
    }

    if (nearScreen) nearScreen.disconnect();
    onScreen.clear();
    $('roster').innerHTML = sorted.map(([key, members]) => {
      const team = key.split('||')[1];
      const div  = key.split('||')[0];

      members.sort((a, b) => a.name.localeCompare(b.name, 'es'));
      const printed = members.filter((m) => m.printedAt).length;
      const given = members.filter((m) => m.deliveredAt).length;

      return '<section class="team">' +
        '<header class="team-head">' +
          '<h2 class="team-name">' + esc(team) + '</h2>' +
          '<span class="team-div">' + esc(divisionLabel(div)) + '</span>' +
          '<span class="team-count">' + members.length + ' jugador' + (members.length === 1 ? '' : 'es') +
            ' · ' + printed + ' impresa' + (printed === 1 ? '' : 's') +
            ' · ' + given + ' entregada' + (given === 1 ? '' : 's') +
          '</span>' +
          // With one team picked, the team bar above already has the print button.
          (activeTeam ? '' : '<button type="button" class="team-print" data-print-team="' + esc(key) + '">Imprimir credenciales</button>') +
        '</header>' +
        '<ul class="team-list">' + members.map(playerRow).join('') + '</ul>' +
      '</section>';
    }).join('');
    photosIn($('roster'));

    $('roster').querySelectorAll('.pl').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.pl-checks')) return;
        openSheet(Number(el.dataset.id));
      });
      el.addEventListener('keydown', (e) => {
        if (e.target.closest('.pl-checks')) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSheet(Number(el.dataset.id)); }
      });
    });
  }

  function playerRow(p) {
    return '<li class="pl" data-id="' + p.id + '" tabindex="0">' +
      (p.photo
        ? '<img class="pl-photo" data-photo="' + esc(p.photo) + '" alt="" />'
        : '<span class="pl-photo pl-photo--none" title="Sin foto">?</span>') +
      '<span class="pl-main">' +
        '<span class="pl-name">' + esc(p.name) +
          (isMinor(p) ? '<span class="pl-minor" title="Menor de edad">MENOR</span>' : '') +
          (!p.photo ? '<span class="pl-nophoto" title="No se puede imprimir su credencial">FALTA FOTO</span>' : '') +
          (!p.idPhoto ? '<span class="pl-nophoto" title="Falta la foto de su ID o pasaporte">FALTA ID</span>' : '') +
        '</span>' +
        '<span class="pl-meta">' + age(p.dob) + ' años · ' + esc(phoneFmt(p.phone)) + '</span>' +
      '</span>' +
      '<span class="pl-since">' + esc(dateFmt(p.createdAt)) + '</span>' +
      // The coach's checkmarks: credential printed, then handed to the player.
      // Printed stays locked while delivered is ticked (delivered implies printed).
      '<span class="pl-checks">' +
        '<label class="pl-check' + (p.printedAt ? ' is-on' : '') + '"' +
          (p.printedAt ? ' title="Impresa el ' + esc(dateFmt(p.printedAt)) + '"' : '') + '>' +
          '<input type="checkbox" data-card="printed" data-id="' + p.id + '"' +
            (p.printedAt ? ' checked' : '') + (p.deliveredAt ? ' disabled' : '') + ' />Impresa</label>' +
        '<label class="pl-check' + (p.deliveredAt ? ' is-on' : '') + '"' +
          (p.deliveredAt ? ' title="Entregada el ' + esc(dateFmt(p.deliveredAt)) + '"' : '') + '>' +
          '<input type="checkbox" data-card="delivered" data-id="' + p.id + '"' +
            (p.deliveredAt ? ' checked' : '') + ' />Entregada</label>' +
      '</span>' +
    '</li>';
  }

  /* Saves a checkmark right away. The roster updates first and goes back if
     the server says no, so a tap on the field never feels slow. */
  async function setCard(id, field, on) {
    const p = players.find((x) => x.id === id);
    if (!p) return;
    const before = { printedAt: p.printedAt, deliveredAt: p.deliveredAt };
    const now = new Date().toISOString();
    if (field === 'delivered') {
      p.deliveredAt = on ? now : null;
      if (on && !p.printedAt) p.printedAt = now;
    } else {
      p.printedAt = on ? now : null;
      if (!on) p.deliveredAt = null;
    }
    render();
    if (usingSample) return;

    try {
      const res = await fetch('/api/player?id=' + id, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ [field]: on }),
      });
      if (res.status === 401) { Object.assign(p, before); showGate('Tu sesión terminó. Vuelve a entrar.'); return; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      p.printedAt = data.printedAt;
      p.deliveredAt = data.deliveredAt;
    } catch (e) {
      Object.assign(p, before);
      alert('No se pudo guardar la marca de ' + p.name + '. Revisa tu conexión e inténtalo otra vez.');
    }
    render();
  }

  $('roster').addEventListener('change', (e) => {
    const box = e.target.closest('[data-card]');
    if (box) setCard(Number(box.dataset.id), box.dataset.card, box.checked);
  });

  /* ---------- player detail ---------- */
  function openSheet(id) {
    const p = players.find((x) => x.id === id);
    if (!p) return;

    const row = (label, value) => value
      ? '<div class="sh-row"><dt>' + esc(label) + '</dt><dd>' + value + '</dd></div>' : '';

    // A box asking for whatever is still missing, with a camera button.
    const missing = (kind, show, msg, btn) => !show ? '' :
      '<div class="sh-addphoto">' +
        '<p>' + msg + '</p>' +
        '<input type="file" id="sheet-' + kind + '" accept="image/*" class="visually-hidden" />' +
        '<label for="sheet-' + kind + '" class="btn btn--ghost">' + btn + '</label>' +
        '<span class="sh-addphoto-status" id="sheet-' + kind + '-status"></span>' +
      '</div>';

    $('sheetBody').innerHTML =
      '<div class="sh-top">' +
        '<img' + (p.photo ? ' data-photo="' + esc(p.photo) + '"' : '') + ' alt="" class="sh-photo" />' +
        '<div>' +
          '<h2 id="sheetName">' + esc(p.name) + '</h2>' +
          '<p class="sh-team">' + esc(p.team) + ' · ' + esc(divisionLabel(p.division)) + '</p>' +
          (isPending(p)
            ? '<span class="sh-pill">Sin terminar</span>'
            : '<span class="sh-pill is-paid">Inscrito</span>') +
        '</div>' +
      '</div>' +
      // One card: a lost credential or a late sign-up.
      (p.photo && !isPending(p)
        ? '<button type="button" class="btn btn--ghost sh-print" id="shPrint">Imprimir su credencial</button>' : '') +
      '<dl class="sh-rows">' +
        row('Nacimiento', esc(p.dob) + ' (' + age(p.dob) + ' años)') +
        row('Teléfono', '<a href="tel:' + esc(p.phone) + '">' + esc(phoneFmt(p.phone)) + '</a>') +
        row('Email', '<a href="mailto:' + esc(p.email) + '">' + esc(p.email) + '</a>') +
        row('Dirección', esc(p.address)) +
        row('Tutor', p.guardianName
          ? esc(p.guardianName) + ' · <a href="tel:' + esc(p.guardianPhone) + '">' +
            esc(phoneFmt(p.guardianPhone)) + '</a>' : '') +
        row('ID / pasaporte', p.idPhoto
          ? '<a href="' + esc(p.idPhoto) + '" target="_blank" rel="noopener" title="Abrir en grande">' +
            '<img src="' + esc(p.idPhoto) + '" alt="ID de ' + esc(p.name) + '" class="sh-id" /></a>' : '') +
        row('Registrado', esc(dateFmt(p.createdAt)) +
          (p.source === 'in_person' ? ' <span class="sh-tag">agregado por la liga</span>' : '')) +
        row('Pago', p.paymentMethod ? esc(payLabel(p.paymentMethod)) : '') +
        row('Nota', esc(p.note || '')) +
        row('Aceptó el descargo', esc(dateFmt(p.waiverAcceptedAt))) +
        row('Credencial', p.deliveredAt
          ? 'Entregada el ' + esc(dateFmt(p.deliveredAt)) + (p.printedAt ? ' · impresa el ' + esc(dateFmt(p.printedAt)) : '')
          : p.printedAt ? 'Impresa el ' + esc(dateFmt(p.printedAt)) + ' · falta entregar' : 'Sin imprimir') +
      '</dl>' +
      '<div class="sh-danger">' +
        '<button type="button" class="sh-del-open" id="delOpen">Quitar de la lista</button>' +
        '<div class="sh-del" id="delBox" hidden>' +
          '<p>Escribe <strong>' + esc(p.name) + '</strong> para confirmar.</p>' +
          '<input type="text" id="delName" autocomplete="off" placeholder="Nombre del jugador" />' +
          '<input type="text" id="delReason" maxlength="200" placeholder="Motivo (opcional)" />' +
          '<p class="sh-del-note">Se puede recuperar después desde Archivados.</p>' +
          '<p class="form-error" id="delErr" hidden></p>' +
          '<button type="button" class="sh-del-go" id="delGo" disabled>Quitar de la lista</button>' +
        '</div>' +
      '</div>' +
      missing('photo', !p.photo,
        '<strong>Sin foto.</strong> No se puede imprimir su credencial hasta que tenga una.',
        'Tomar o subir foto') +
      missing('id', !p.idPhoto,
        '<strong>Falta su ID o pasaporte.</strong> Tómale una foto a su identificación.' +
          (isMinor(p) ? ' Por ser menor de edad, también sirve su ID de la escuela.' : ''),
        'Tomar o subir foto del ID');

    const face = $('sheetBody').querySelector('.sh-photo[data-photo]');
    if (face) fillPhoto(face);

    if ($('shPrint')) $('shPrint').addEventListener('click', () => { closeSheet(); openPrint([p]); });

    // The confirm button stays dead until the typed name matches the row.
    const delName = $('delName');
    const delGo = $('delGo');
    const norm = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();

    $('delOpen').addEventListener('click', () => {
      $('delBox').hidden = false;
      $('delOpen').hidden = true;
      delName.focus();
    });

    delName.addEventListener('input', () => {
      delGo.disabled = norm(delName.value) !== norm(p.name);
    });

    delGo.addEventListener('click', async () => {
      delGo.disabled = true;
      delGo.textContent = 'Quitando…';
      try {
        const res = await fetch('/api/player?id=' + p.id, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: delName.value, reason: $('delReason').value }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          $('delErr').textContent = data.message || 'No se pudo quitar.';
          $('delErr').hidden = false;
          delGo.disabled = false;
          delGo.textContent = 'Quitar de la lista';
          return;
        }
        closeSheet();
        await load();
      } catch (e) {
        $('delErr').textContent = 'No se pudo conectar.';
        $('delErr').hidden = false;
        delGo.disabled = false;
        delGo.textContent = 'Quitar de la lista';
      }
    });

    ['photo', 'id'].forEach((kind) => {
      const picker = $('sheet-' + kind);
      if (!picker) return;
      picker.addEventListener('change', async (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        const ok = await window.LVSL_ADMIN_ADD.uploadPhotoFor(p.id, f, $('sheet-' + kind + '-status'), kind);
        if (ok) { closeSheet(); await load(); }
      });
    });

    $('sheet').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeSheet() {
    $('sheet').hidden = true;
    document.body.style.overflow = '';
  }

  $('sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });

  /* ---------- archived players ---------- */
  async function openBin() {
    const body = $('binBody');
    body.innerHTML = '<p class="bin-empty">Cargando…</p>';
    $('binSheet').hidden = false;
    document.body.style.overflow = 'hidden';

    let list = [];
    try {
      const res = await fetch('/api/players?archived=1', { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      list = await res.json();
    } catch (e) {
      body.innerHTML = '<p class="bin-empty">No se pudo cargar.</p>';
      return;
    }

    if (!list.length) {
      body.innerHTML = '<p class="bin-empty">No has quitado a nadie.</p>';
      return;
    }

    body.innerHTML = '<ul class="bin-list">' + list.map((p) =>
      '<li class="bin" data-id="' + p.id + '">' +
        '<span class="bin-main">' +
          '<span class="bin-name">' + esc(p.name) + '</span>' +
          '<span class="bin-meta">' + esc(p.team) + ' · ' + esc(divisionLabel(p.division)) + '</span>' +
          '<span class="bin-meta">Quitado ' + esc(dateFmt(p.deletedAt)) +
            (p.deletedReason ? ' — ' + esc(p.deletedReason) : '') + '</span>' +
        '</span>' +
        '<button type="button" class="bin-restore" data-restore="' + p.id + '">Restaurar</button>' +
        '<button type="button" class="bin-purge" data-purge="' + p.id + '" ' +
          'data-name="' + esc(p.name) + '">Borrar para siempre</button>' +
      '</li>').join('') + '</ul>';

    body.querySelectorAll('[data-restore]').forEach((b) => {
      b.addEventListener('click', async () => {
        b.disabled = true;
        const res = await fetch('/api/player?id=' + b.dataset.restore, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ restore: true }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) { alert(d.message || 'No se pudo restaurar.'); b.disabled = false; return; }
        await load();
        await openBin();
      });
    });

    // Permanent removal asks for the name a second time, on a row that is
    // already archived. Two separate decisions, never one click.
    body.querySelectorAll('[data-purge]').forEach((b) => {
      b.addEventListener('click', async () => {
        const typed = window.prompt(
          'Esto borra a ' + b.dataset.name + ' para siempre. No se puede deshacer.\n\n' +
          'Escribe el nombre completo para confirmar:');
        if (typed === null) return;
        b.disabled = true;
        const res = await fetch('/api/player?id=' + b.dataset.purge + '&purge=1', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: typed }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) { alert(d.message || 'No se pudo borrar.'); b.disabled = false; return; }
        await openBin();
      });
    });
  }

  $('binBtn').addEventListener('click', openBin);
  $('binSheet').addEventListener('click', (e) => {
    if (e.target.closest('[data-close-bin]')) {
      $('binSheet').hidden = true;
      document.body.style.overflow = '';
    }
  });

  /* ---------- CSV ---------- */
  function toCsv(list) {
    const head = ['Division', 'Equipo', 'Nombre', 'Nacimiento', 'Edad', 'Menor',
                  'Telefono', 'Email', 'Direccion', 'Tutor', 'Telefono tutor',
                  'Estado', 'Foto ID', 'Registrado', 'Acepto descargo',
                  'Credencial impresa', 'Credencial entregada'];

    // Excel and Sheets both read a quoted field; a quote inside one is doubled.
    // A value starting with = + - @ (or tab/CR) would run as a formula in
    // Excel; a leading apostrophe keeps it plain text.
    const cell = (v) => {
      let s = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };

    const rows = list.map((p) => [
      divisionLabel(p.division), p.team, p.name, p.dob, age(p.dob), isMinor(p) ? 'SI' : '',
      phoneFmt(p.phone), p.email, p.address, p.guardianName, phoneFmt(p.guardianPhone),
      isPending(p) ? 'SIN TERMINAR' : 'INSCRITO', p.idPhoto ? 'SI' : 'FALTA',
      p.createdAt, p.waiverAcceptedAt, p.printedAt || '', p.deliveredAt || '',
    ].map(cell).join(','));

    // BOM so Excel opens the accents correctly.
    return '﻿' + [head.map(cell).join(',')].concat(rows).join('\r\n');
  }

  $('csvBtn').addEventListener('click', () => {
    const list = visible();
    const blob = new Blob([toCsv(list)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = 'lvsl-jugadores-' + stamp + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  /* ---------- printable credentials ----------
     Two ways out: the league's Magicard 300 (one CR80 card per page, edge to
     edge, landscape) or plain paper (8 per letter sheet to cut). Players without a photo
     are left out, since a credential without one can't identify anyone.
     Printing is per team or per player (from their panel); there is no
     print-all, so one click can't send the whole league to the card printer. */
  let printList = [];

  // Horizontal CR80 card (3.375 x 2.125in). Bands are SVG so they print even
  // with "Print backgrounds" off.
  const BAND_TOP = '<svg class="cred-band cred-band--top" viewBox="0 0 100 52" preserveAspectRatio="none" aria-hidden="true">' +
    '<rect width="100" height="48" fill="#0B0B0C"/><rect y="48" width="100" height="4" fill="#FC8C00"/></svg>';
  const BAND_FOOT = '<svg class="cred-band cred-band--foot" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">' +
    '<rect width="100" height="30" fill="#FFF1DC"/></svg>';

  const dobFmt = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ''); return m ? m[2] + '/' + m[3] + '/' + m[1] : (d || ''); };

  const credHtml = (p) =>
    '<div class="cred">' + BAND_TOP + BAND_FOOT +
      '<div class="cred-top">' +
        '<img src="assets/logo.jpg" alt="" class="cred-crest" />' +
        '<span class="cred-league">LAS VEGAS SOCCER LEAGUE</span>' +
      '</div>' +
      (CFG.season ? '<span class="cred-season">' + esc(CFG.season) + '</span>' : '') +
      '<div class="cred-body">' +
        '<img data-photo="' + esc(p.photo) + '" alt="" class="cred-photo" />' +
        '<div class="cred-info">' +
          // Long names get a smaller size so they stay within two lines.
          '<div class="cred-name' + (p.name.length > 30 ? ' cred-name--xl' : p.name.length > 20 ? ' cred-name--long' : '') + '">' + esc(p.name) + '</div>' +
          // Coach's order (2026-10-26): name, birth date, team, division (bigger).
          '<div class="cred-dob"><span>Nacimiento</span> ' + esc(dobFmt(p.dob)) + '</div>' +
          '<div class="cred-team' + (p.team.length > 18 ? ' cred-team--long' : '') + '">' + esc(p.team) + '</div>' +
          '<div class="cred-div' + (divisionLabel(p.division).length > 17 ? ' cred-div--long' : '') + '"><span>División</span>' + esc(divisionLabel(p.division)) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="cred-foot"><span>lvsl.futbol</span><span>#' + esc(String(p.id || '')) + '</span></div>' +
    '</div>';

  // Safari ignores the card page size and prints each card on a letter page.
  const isSafari = /^((?!chrome|chromium|crios|fxios|android|edg).)*safari/i.test(navigator.userAgent);

  const printButtons = (on) =>
    document.querySelectorAll('[data-print-mode]').forEach((b) => { b.disabled = !on; });

  let printTurn = 0;                 // closing or reopening the window cancels the one before

  function openPrint(list) {
    printTurn++;
    printList = list.filter((p) => p.photo);
    const missing = list.length - printList.length;
    const n = printList.length;
    $('prLede').textContent = (n ? n + ' credencial' + (n === 1 ? '' : 'es') : 'Nadie tiene foto todavía') +
      (missing ? ' · ' + missing + ' sin foto no se imprime' + (missing === 1 ? '' : 'n') : '');
    printButtons(n > 0);
    $('prPreview').innerHTML = printList.map(credHtml).join('');
    $('prPreview').querySelectorAll('img[data-photo]').forEach(fillPhoto);
    $('prPreview').hidden = !n;
    $('prSafari').hidden = !isSafari;
    $('printSheet').hidden = false;
  }

  function closePrint() { printTurn++; $('printSheet').hidden = true; }

  async function printCards(mode) {
    const turn = printTurn;
    const list = printList;
    const n = list.length;
    let got = 0;
    const progress = () => { $('prLede').textContent = 'Cargando fotos… ' + got + ' de ' + n; };

    // Print only once every photo has loaded, or cards come out blank.
    printButtons(false);
    progress();
    const loaded = await Promise.allSettled(list.map((p) => loadPhoto(p.photo).then((u) => {
      got++;
      if (turn === printTurn) progress();
      return u;
    })));
    if (turn !== printTurn) return;
    printButtons(true);

    const failed = loaded.filter((r) => r.status === 'rejected').length;
    if (failed) {
      $('prLede').textContent = (failed === 1 ? 'No cargó 1 foto' : 'No cargaron ' + failed + ' fotos') +
        ', así que no se imprimió nada. Inténtalo otra vez en un momento.';
      return;
    }

    $('credSheet').innerHTML = list.map(credHtml).join('');
    $('credSheet').querySelectorAll('img[data-photo]').forEach((img, i) => { img.src = loaded[i].value; });

    // @page can't be scoped by a class, so the page size for this print is
    // swapped in here: one card per page for the Magicard, letter otherwise.
    document.body.dataset.print = mode;
    $('pageSize').textContent = mode === 'card'
      ? '@page { size: 3.375in 2.125in; margin: 0; }'
      : '@page { margin: .35in; }';
    closePrint();

    const imgs = [...$('credSheet').querySelectorAll('img')];
    await Promise.all(imgs.map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
    window.print();
  }

  // Each team's header has its own print button (playoffs go team by team).
  $('roster').addEventListener('click', (e) => {
    const b = e.target.closest('[data-print-team]');
    if (!b) return;
    const [div, team] = b.dataset.printTeam.split('||');
    openPrint(visible().filter((p) => p.division === div && p.team === team));
  });

  $('printSheet').addEventListener('click', (e) => {
    if (e.target.closest('[data-close-print]')) return closePrint();
    const b = e.target.closest('[data-print-mode]');
    if (b && !b.disabled) printCards(b.dataset.printMode);
  });

  /* ---------- wire up ---------- */
  function render() {
    renderTeamPick();
    const list = visible();
    renderStats(list);
    renderTabs();
    renderTeamBar(list);
    renderRoster(list);
  }

  $('search').addEventListener('input', render);
  $('minorsOnly').addEventListener('change', render);

  if (window.LVSL_ADMIN_ADD) window.LVSL_ADMIN_ADD.init(load);

  start();
})();

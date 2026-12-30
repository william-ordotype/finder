// Exécuter avec node --test tests/finder-empty-results.test.mjs (sans dépendance ni réseau).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInContext, runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../ordotype-index-2026-04-07.js', import.meta.url), 'utf8');
const empty = { hits: { hits: [] } };
const hit = { _source: { Name: 'Toux', Slug: 'toux' } };

// Un menu déjà ouvert sur un préfixe, avec ses onglets et une fiche cliquable.
// Seuls le DOM, le transport et la journalisation sont simulés.
// `storage` : stockage du navigateur, à passer d'un appel à l'autre pour simuler deux pages.
function finder(storage = new Map()) {
  const calls = [], logs = [], onFocus = [], timers = [], early = [], errors = [];
  const location = new URL('https://example.test/');
  const input = {
    id: 'search-bar-main', value: 'pe',
    getAttribute: () => null, getBoundingClientRect: () => ({}),
    addEventListener(type, fn) { if (type === 'focus') onFocus.push(fn); },
  };
  function element(tag) {
    return {
      tag, style: {}, children: [], classList: { add() {}, remove() {} },
      setAttribute() {}, addEventListener() {},
      appendChild(child) { this.children.push(child); },
      set textContent(value) { this.children = [value]; },
      get textContent() { return this.children.map(c => c.textContent ?? c).join(''); },
      set innerHTML(value) { assert.equal(value, ''); this.children = []; },
      querySelectorAll() { return []; },
      click() { location.href = this.href; },
    };
  }
  const body = element('div');
  body.appendChild({ tag: 'a', click() { location.href = '/pathologies/ancienne'; } });
  const tabs = { querySelector: sel => sel.includes('search-result-body') ? body : null };
  let menu = {
    querySelector: sel => sel === '#filter' ? tabs : tabs.querySelector(sel),
    querySelectorAll: sel => sel === 'a.search-result' ? body.children.filter(c => c.tag === 'a') : [],
    remove() { menu = null; },
  };
  const doc = {
    head: element('head'), body: { appendChild(node) { menu = node; } },
    createElement: element, createTextNode: String, addEventListener() {},
    getElementById(id) { return id === input.id ? input : id === 'search-results' ? menu : null; },
    querySelector: sel => sel === '#search-results' ? menu : null,
  };
  const api = {
    setTimeout: fn => timers.push(fn),
    document: doc, window: { location, innerWidth: 1200, addEventListener() {}, matchMedia: () => ({ matches: true }) },
    localStorage: {
      getItem: key => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    navigator: { userAgent: 'Navigateur de test' },
    console: { error: (...args) => errors.push(args), log() {} },
    // Réponses d'un groupe de lettres : une fiche par lettre, sauf « f » (aucune).
    lettersReply: group => ({ ok: true, json: () => ({ responses: [...group].map(l =>
      l === 'f' ? { status: 200 } :
      { status: 200, hits: { hits: [{ _source: { Name: l, Slug: `fiche-${l}` } }, { _source: { Name: 'HTA', Slug: 'hta' } }] } }) }) }),
    async fetch(url, { body }) {
      if (url.includes('/_msearch')) {
        const group = body.trim().split('\n').filter((_, i) => i % 2).map(line => /"query":"(.)"/.exec(line)[1]).join('');
        early.push(group);
        // Comme Elastic : filter_path retire de la liste une réponse dont il ne reste rien.
        assert.match(url, /filter_path=responses\.status,/);
        assert.equal(body.split('\n').length, group.length * 2 + 1);
        return api.lettersReply(group);
      }
      if (!JSON.parse(body).suggest) { early.push('connexion'); return { ok: true }; }
      calls.push(JSON.parse(body).suggest.med_suggest.prefix);
      early.push('frappe');
      return api.reply;
    },
  };
  runInNewContext(source, api);
  api.scheduleQueryLog = (...args) => logs.push(args);
  function type(value, data = empty) {
    input.value = value;
    api.reply = { ok: true, json: () => data };
    return api.inputEvent(input, { inputType: 'insertText' });
  }
  return {
    type, location, calls, logs, input, api, early, errors,
    get menu() { return menu; },
    get links() { return menu.querySelectorAll('a.search-result'); },
    get message() { return menu.querySelector('#filter') ? body.textContent : menu.textContent; },
    pause: () => timers.splice(0).forEach(fn => fn()),
    close: () => menu.remove(),
    focus: () => Promise.all(onFocus.map(fn => fn({ target: input }))),
    key: keyCode => api.keyDownEvent({ keyCode, currentTarget: input, preventDefault() {} }),
  };
}

test('zéro résultat retire les anciennes fiches, conserve les filtres et sécurise Entrée', async () => {
  const f = finder();
  await f.type('pemphigus');
  f.pause();
  assert.equal(f.links.length, 0);
  assert.ok(f.menu.querySelector('#filter'));
  assert.match(f.message, /Pas de résultats.*pemphigus/);
  f.key(40);
  f.key(13);
  assert.equal(f.location.pathname, '/search-result');
  assert.equal(f.location.searchParams.get('query'), 'pemphigus');
  assert.deepEqual(f.calls, ['pemphigus']);
  assert.deepEqual(f.logs, [['pemphigus', false]]);
});

test('une réponse vide tardive ne remplace ni une fiche ni une vraie suggestion', async () => {
  for (const data of [{ hits: { hits: [hit] } }, { ...empty, suggest: { med_suggest: [{ options: [hit] }] } }]) {
    const f = finder();
    let finish;
    const pending = f.type('pemphigus', new Promise(resolve => { finish = resolve; }));
    await f.type('toux', data);
    finish(empty);
    await pending;
    assert.equal(f.links.length, 1);
    assert.equal(f.links[0].href, 'https://example.test/pathologies/toux');
    assert.deepEqual(f.logs, [['toux', true]]);
  }
});

test('effacer le champ ferme le menu, même si une requête se termine ensuite', async () => {
  const f = finder();
  const pending = f.type('pemphigus');
  await f.type('  ');
  await pending;
  assert.equal(f.menu, null);
  assert.deepEqual(f.calls, ['pemphigus']);
  assert.deepEqual(f.logs, []);
});

test('un retour dans le champ ou un clic de filtre ne conserve pas les anciens liens', async () => {
  for (const action of [f => f.focus(), f => f.api.clickEvent('medecine-generale')]) {
    const f = finder();
    f.api.reply = { ok: true, json: () => empty };
    await action(f);
    assert.equal(f.links.length, 0);
    assert.equal(f.calls.length, 1);
  }
});

test('une panne retire les anciens liens sans compter une recherche sans résultat', async () => {
  const f = finder();
  f.input.value = 'pemphigus';
  f.api.reply = { ok: false, status: 503 };
  await f.api.inputEvent(f.input, {});
  f.pause();
  assert.equal(f.links.length, 0);
  assert.match(f.message, /indisponible/i);
  assert.deepEqual(f.logs, []);
  assert.deepEqual(f.calls, ['pemphigus']);
});

test('une panne propose des solutions et un e-mail prêt, sans le texte recherché', async () => {
  const f = finder();
  f.input.value = 'pemphigus';
  f.api.reply = { ok: false, status: 401, statusText: '' };
  await f.api.inputEvent(f.input, {});
  f.pause();
  assert.match(f.message, /Rechargez la page/);
  assert.match(f.message, /bloqueur de publicité/);
  assert.doesNotMatch(f.message, /orthographe/);
  const found = [];
  (function walk(node) { if (node.href) found.push(node.href); (node.children || []).forEach(walk); })(f.api.failureNotice());
  assert.equal(found[0], '/pathologies');
  const mail = decodeURIComponent(found[1]);
  assert.match(mail, /^mailto:support@ordotype\.fr\?subject=/);
  assert.match(mail, /Erreur : HTTP 401\r\n/);
  assert.doesNotMatch(mail, /pemphigus/);
});

test('sans panne, le message sur l’orthographe ne change pas', async () => {
  const f = finder();
  await f.type('pemphigus');
  f.pause();
  assert.match(f.message, /Pas de résultats pour "pemphigus"/);
  assert.doesNotMatch(f.message, /bloqueur/);
});

test('la liste reste visible pendant la frappe et accepte une nouvelle recherche après le message', async () => {
  const f = finder();
  let finish;
  const pending = f.type('pemphigus', new Promise(resolve => { finish = resolve; }));
  assert.equal(f.links.length, 1);
  finish(empty);
  await pending;
  assert.equal(f.links.length, 1);
  f.pause();
  assert.equal(f.links.length, 0);
  await f.type('toux', { hits: { hits: [hit] } });
  assert.equal(f.links.length, 1);
  f.key(40);
  f.key(13);
  assert.equal(f.location.pathname, '/pathologies/toux');
  assert.deepEqual(f.calls, ['pemphigus', 'toux']);
});

test('à texte identique, la réponse du filtre est prioritaire sur une ancienne réponse vide', async () => {
  const f = finder();
  let finish;
  const pending = f.type('toux', new Promise(resolve => { finish = resolve; }));
  f.api.reply = { ok: true, json: () => ({ hits: { hits: [hit] } }) };
  await f.api.clickEvent('medecine-generale');
  finish(empty);
  await pending;
  assert.equal(f.links.length, 1);
  assert.equal(f.links[0].href, 'https://example.test/pathologies/toux');
  assert.deepEqual(f.calls, ['toux', 'toux']);
});

const settle = () => new Promise(resolve => setImmediate(resolve));
async function focusEmpty(f) {
  f.input.value = '';
  await f.focus();
  await settle();
}
const slugs = f => f.links.map(a => a.href.split('/').pop());

test('le focus sur un champ vide ouvre la connexion et prépare les lettres, sans rien chercher ni afficher', async () => {
  const f = finder();
  f.close();
  await focusEmpty(f);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.early, ['connexion', 'cdhpa', 'msvet', 'igolb', 'rfnu']);
  assert.equal(f.menu, null);
  await focusEmpty(f);
  assert.equal(f.early.length, 5, 'un deuxième focus ne redemande rien');
});

test('/search-result ouvre la connexion sans demander les lettres, qu’elle n’affiche pas', async () => {
  const f = finder();
  f.location.pathname = '/search-result';
  await focusEmpty(f);
  assert.deepEqual(f.early, ['connexion']);
});

test('la première lettre s’affiche sans réseau, fiche épinglée en tête, majuscule comprise', async () => {
  const f = finder();
  await focusEmpty(f);
  await f.type('a');
  assert.deepEqual(slugs(f), ['fiche-a', 'hta']);
  await f.type('h');
  assert.deepEqual(slugs(f), ['hta', 'fiche-h'], '« h » : fiche HTA épinglée');
  await f.type('H');
  assert.deepEqual(slugs(f), ['hta', 'fiche-h']);
  assert.deepEqual(f.calls, []);
  await f.type('hy', { hits: { hits: [hit] } });
  assert.deepEqual(f.calls, ['hy']);
});

test('lettre sans fiche, lettre rare, accent ou autre filtre : le serveur est interrogé', async () => {
  const f = finder();
  await focusEmpty(f);
  for (const q of ['f', 'w', 'é', '1']) await f.type(q, { hits: { hits: [hit] } });
  assert.deepEqual(f.calls, ['f', 'w', 'e', '1']);
  await f.type('n');
  assert.deepEqual(slugs(f), ['fiche-n', 'hta'], 'les lettres après « f » ne sont pas décalées');
  await f.api.clickEvent('rhumatologie');
  assert.deepEqual(f.calls.slice(4), ['n']);
});

test('une recherche tapée pendant la préparation passe devant les groupes suivants', async () => {
  const f = finder();
  let first, typed;
  const reply = f.api.lettersReply;
  f.api.lettersReply = group => group === 'cdhpa' ? new Promise(done => { first = () => done(reply(group)); }) : reply(group);
  const focus = focusEmpty(f);
  await new Promise(setImmediate);
  assert.deepEqual(f.early, ['connexion', 'cdhpa']);
  f.input.value = 'm';
  f.api.reply = new Promise(done => { typed = () => done({ ok: true, json: () => ({ hits: { hits: [hit] } }) }); });
  const typing = f.api.inputEvent(f.input, { inputType: 'insertText' });
  first();
  await new Promise(setImmediate);
  assert.deepEqual(f.early, ['connexion', 'cdhpa', 'frappe'], 'rien d’autre ne part avant la réponse');
  typed();
  await Promise.all([typing, focus]);
  await new Promise(setImmediate);
  assert.deepEqual(f.early.slice(3), ['msvet', 'igolb', 'rfnu']);
  assert.deepEqual(slugs(f), ['toux']);
  await f.type('c');
  assert.deepEqual(slugs(f), ['fiche-c', 'hta']);
});

test('changer de filtre pendant la préparation ne mélange pas les fiches des deux filtres', async () => {
  const storage = new Map(), f = finder(storage);
  let first;
  const reply = f.api.lettersReply;
  f.api.lettersReply = group => new Promise(done => { first = () => done(reply(group)); });
  focusEmpty(f);
  await new Promise(setImmediate);
  const old = first;
  f.api.lettersReply = group => ({ ok: true, json: () => ({ responses: [...group].map(() => ({ status: 200, hits: { hits: [{ _source: { Name: 'R', Slug: 'rhumato' } }] } })) }) });
  runInContext("activeFilter = 'rhumatologie'", f.api);
  await focusEmpty(f);
  old();
  await new Promise(setImmediate);
  assert.equal(JSON.parse(storage.get('ot_first_letters')).value.filter, 'rhumatologie');
  assert.equal(f.early.filter(x => x === 'msvet').length, 1, 'l’ancien chargement s’arrête');
  await f.type('c');
  assert.deepEqual(slugs(f), ['rhumato']);
});

test('changer de filtre puis revenir n’enregistre jamais une liste incomplète', async () => {
  const storage = new Map(), f = finder(storage), waiting = [];
  const reply = f.api.lettersReply;
  f.api.lettersReply = group => new Promise(done => waiting.push(() => done(reply(group))));
  focusEmpty(f);
  await settle();
  runInContext("activeFilter = 'rhumatologie'", f.api);
  focusEmpty(f);
  await settle();
  runInContext("activeFilter = ''", f.api);
  focusEmpty(f);
  await settle();
  assert.equal(waiting.length, 3);
  for (let i = 0; i < 6; i++) {
    for (const go of waiting.splice(0)) go();
    await settle();
    const saved = storage.get('ot_first_letters');
    if (saved) assert.equal(Object.keys(JSON.parse(saved).value.lists).length, 19);
  }
  assert.equal(JSON.parse(storage.get('ot_first_letters')).value.filter, '');
  assert.equal(f.early.filter(x => x === 'rfnu').length, 1, 'un seul chargement va au bout');
});

test('les lettres sont gardées d’une page à l’autre, redemandées après 6 h, oubliées après 7 jours', async () => {
  const storage = new Map(), hours = 3600e3;
  await focusEmpty(finder(storage));
  const age = h => {
    const item = JSON.parse(storage.get('ot_first_letters'));
    item.value.at = Date.now() - h * hours;
    item.expiration = item.value.at + 7 * 24 * hours;
    storage.set('ot_first_letters', JSON.stringify(item));
  };
  const next = async () => {
    const f = finder(storage);
    f.api.lettersReply = () => new Promise(() => {});   // réponse jamais arrivée
    await focusEmpty(f);
    await f.type('a', { hits: { hits: [hit] } });
    return [f.early.includes('cdhpa'), f.calls.length];
  };
  age(1);
  assert.deepEqual(await next(), [false, 0]);
  age(7);
  assert.deepEqual(await next(), [true, 0], 'ancienne liste affichée pendant la mise à jour');
  age(7 * 24 + 1);
  assert.deepEqual(await next(), [true, 1]);
});

test('préparation en échec ou stockage refusé : la recherche marche, sans erreur signalée', async () => {
  const offline = { get ok() { throw new TypeError('Failed to fetch'); } };
  const partial = { ok: true, json: () => ({ responses: [{ status: 200, hits: { hits: [hit] } }, { status: 429 }] }) };
  for (const reply of [{ ok: false, status: 503 }, offline, partial]) {
    const storage = new Map(), f = finder(storage);
    f.api.lettersReply = () => reply;
    await focusEmpty(f);
    await f.type('c', { hits: { hits: [hit] } });
    assert.deepEqual(slugs(f), ['toux']);
    assert.deepEqual(f.calls, ['c']);
    assert.equal(storage.has('ot_first_letters'), false);
    assert.deepEqual(f.errors, []);
  }
  const f = finder();
  f.api.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  await focusEmpty(f);
  await f.type('a');
  assert.deepEqual(f.calls, [], 'les lettres servent quand même sur cette page');
  assert.deepEqual(f.errors, []);
});

test('une réponse vide au milieu d’un mot n’affiche aucun message si la frappe continue', async () => {
  const f = finder();
  await f.type('fibrill');
  await f.type('fibrilla');
  assert.equal(f.links.length, 1);
  await f.type('fibrillation', { hits: { hits: [hit] } });
  f.pause();
  assert.equal(f.links.length, 1);
  assert.equal(f.links[0].href, 'https://example.test/pathologies/toux');
});

test('flèche bas puis Entrée avant la pause ne sélectionnent pas une ancienne fiche', async () => {
  const f = finder();
  await f.type('pemphigus');
  f.key(40);
  assert.equal(f.links.length, 0);
  f.key(13);
  assert.equal(f.location.pathname, '/search-result');
});

test('une liste fermée pendant l’attente ne se rouvre pas', async () => {
  const f = finder();
  await f.type('pemphigus');
  f.close();
  f.pause();
  assert.equal(f.menu, null);
});

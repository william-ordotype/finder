// Exécuter avec node --test tests/finder-empty-results.test.mjs (sans dépendance ni réseau).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../ordotype-index-2026-04-07.js', import.meta.url), 'utf8');
const empty = { hits: { hits: [] } };
const hit = { _source: { Name: 'Toux', Slug: 'toux' } };

// Un menu déjà ouvert sur un préfixe, avec ses onglets et une fiche cliquable.
// Seuls le DOM, le transport et la journalisation sont simulés.
function finder() {
  const calls = [], logs = [], onFocus = [], timers = [];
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
    async fetch(_url, { body }) {
      calls.push(JSON.parse(body).suggest.med_suggest.prefix);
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
    type, location, calls, logs, input, api,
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

test('le focus sur un champ vide ne lance aucune recherche', async () => {
  const f = finder();
  f.input.value = '';
  await f.focus();
  assert.deepEqual(f.calls, []);
  assert.equal(f.api.document.head.children[0].rel, 'preconnect');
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

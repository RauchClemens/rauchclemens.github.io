import { changeRoom, makePrompt, newRoom, viewRoom } from './game.js';

const $ = (id) => document.getElementById(id);
const workbench = $('workbench');
const fields = workbench.elements;
const page = new URL(location.href);
const fragment = new URLSearchParams(page.hash.slice(1));
const roomId = page.searchParams.get('runde');
const serverParam = page.searchParams.get('server');
const token = fragment.get('zugang') || '';
const storeKey = 'songduell.rooms.v1';
let server = null;
let state;
let selectedTeam;
let loadedTeam;
let submitting = false;
let boardSignature;
let linksSignature;

function show(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function roomLink(id, access, endpoint = serverParam) {
  const url = new URL('./', page);
  if (id) url.searchParams.set('runde', id);
  if (endpoint) url.searchParams.set('server', endpoint);
  if (access) url.hash = new URLSearchParams({ zugang: access }).toString();
  return url.href;
}

function node(tag, value, classes) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (classes) element.className = classes;
  return element;
}

function external(label, url) {
  const a = node('a', label, 'button');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function button(label, action, classes) {
  const control = node('button', label, classes);
  control.type = 'button';
  control.addEventListener('click', () => perform(() => action(control)));
  return control;
}

async function perform(action) {
  try {
    show('');
    await action();
  } catch (error) {
    show(error.message || 'Die Aktion ist fehlgeschlagen.');
  }
}

async function copy(value, success) {
  if (!value.trim()) throw new Error('Das Feld ist noch leer.');
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      show(success);
      return;
    } catch {}
  }
  const input = node('textarea');
  input.value = value;
  input.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
  document.body.append(input);
  const previous = document.activeElement;
  input.select();
  const copied = document.execCommand('copy');
  input.remove();
  previous?.focus();
  if (!copied) {
    window.prompt('Bitte diesen Inhalt kopieren:', value);
    return;
  }
  show(success);
}

function localRequest(action, data, access) {
  const rooms = JSON.parse(localStorage.getItem(storeKey) || '{}');
  const room = action === 'create' ? newRoom(data.count) : rooms[roomId];
  if (!room) throw new Error('Diese Runde wurde in einem anderen Browser gestartet.');
  if (action !== 'read') {
    if (action !== 'create') changeRoom(room, access, action, data);
    rooms[room.id] = room;
    localStorage.setItem(storeKey, JSON.stringify(rooms));
  }
  return action === 'create' ? { id: room.id, token: room.token } : viewRoom(room, access, false);
}

async function remoteRequest(action, data, access) {
  const path = action === 'create' ? 'rooms' : 'rooms/' + encodeURIComponent(roomId);
  const suffix = ['create', 'read'].includes(action) ? '' : '/' + action;
  const headers = {};
  if (access) headers.Authorization = 'Bearer ' + access;
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path + suffix, server), {
    method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Der Spielserver meldet einen Fehler.');
  return result;
}

function request(action, data, access = token) {
  return server ? remoteRequest(action, data, access) : localRequest(action, data, access);
}

function team() {
  return state?.team || (!server && state?.host ? selectedTeam : null);
}

function teamToken() {
  return team()?.token || token;
}

function readForm() {
  return Object.fromEntries(new FormData(workbench));
}

function draftKey(id) {
  return 'songduell.draft.' + roomId + '.' + id;
}

function saveDraft() {
  if (loadedTeam) localStorage.setItem(draftKey(loadedTeam), JSON.stringify(readForm()));
}

function renderStudio() {
  const active = team();
  $('studio').hidden = !active || state.phase !== 'write';
  if ($('studio').hidden) return;
  const song = active.song || state.songs.find((entry) => entry.id === active.id);
  $('team-label').textContent = 'Gruppe ' + active.id;
  $('generate').hidden = !state.ai;
  $('submitted').textContent = song ? 'Song eingereicht · Änderungen bis zur Abstimmung möglich' : '';
  if (loadedTeam === active.id) return;
  const draft = JSON.parse(localStorage.getItem(draftKey(active.id)) || '{}');
  workbench.reset();
  for (const [name, value] of Object.entries({ name: 'Gruppe ' + active.id, ...song, ...draft })) {
    if (['name', 'genre', 'idea', 'lyrics', 'title', 'url'].includes(name)) fields[name].value = value;
  }
  $('prompt-field').hidden = true;
  $('open-chat').hidden = true;
  loadedTeam = active.id;
}

function renderLinks() {
  const signature = JSON.stringify([state.phase, state.invites, selectedTeam?.id]);
  if (signature === linksSignature) return;
  linksSignature = signature;
  const items = state.invites.map((invite) => {
    if (server) {
      return button('Link für Gruppe ' + invite.id, () => copy(
        roomLink(state.id, invite.token), 'Gruppenlink kopiert. Bitte nur mit dieser Gruppe teilen.',
      ));
    }
    const control = button('Gruppe ' + invite.id + ' wählen', async () => {
      selectedTeam = invite;
      await refresh();
      const target = state.phase === 'write' ? $('studio') : $('board');
      target.scrollIntoView({ block: 'start' });
    });
    control.setAttribute('aria-pressed', String(invite.id === selectedTeam?.id));
    return control;
  });
  if (server) items.unshift(button('Beamerlink kopieren', () => copy(roomLink(state.id), 'Beamerlink kopiert.')));
  $('team-links').replaceChildren(...(state.phase === 'results' && !server ? [] : items));
}

function renderBoard() {
  const stage = state.phase;
  const active = team();
  $('board').hidden = stage === 'write' && !state.host;
  if ($('board').hidden) return;
  const signature = JSON.stringify([stage, active?.id, active?.vote, state.songs, state.voted]);
  if (signature === boardSignature) return;
  boardSignature = signature;
  $('board-title').textContent = { write: 'Eingereichte Songs', vote: 'Hören & wählen', results: 'Siegerehrung' }[stage];
  $('board-hint').textContent = stage === 'write' ? 'Die Abstimmung beginnt, wenn die Moderation sie freigibt.'
    : stage === 'results' ? state.voted + ' Gruppen haben abgestimmt.'
    : active?.vote ? 'Eure Stimme ist gezählt.'
    : active ? 'Gruppe ' + active.id + ' · Wählt euren Favoriten. Die Stimme ist endgültig.'
    : 'Zum Abstimmen den Gruppenlink öffnen oder am gemeinsamen Gerät eine Gruppe wählen.';
  const top = state.songs[0]?.votes;
  const tie = stage === 'results' && state.songs.filter((song) => song.votes === top).length > 1;
  const cards = state.songs.map((song) => {
    const entry = node('article', null, 'song');
    entry.append(node('h3', song.title), node('p', song.name + ' · ' + song.genre));
    if (stage === 'results') {
      if (song.votes === top) {
        entry.classList.add('winner');
        entry.append(node('p', tie ? 'Geteilter 1. Platz' : 'Gewinner-Song', 'winner-label'));
      }
      entry.append(node('p', song.votes + (song.votes === 1 ? ' Stimme' : ' Stimmen')));
    }
    const actions = node('div', null, 'actions');
    actions.append(external('In Suno anhören', song.url));
    if (stage === 'vote' && active && !active.vote && song.id !== active.id) {
      actions.append(button('Stimme abgeben', async () => {
        if (!window.confirm('Für „' + song.title + '“ abstimmen?')) return;
        const key = teamToken();
        await request('vote', { id: song.id }, key);
        await refresh();
      }, 'primary'));
    }
    if (stage === 'vote' && active?.vote === song.id) actions.append(node('span', 'Eure Wahl'));
    entry.append(actions);
    return entry;
  });
  $('songs').replaceChildren(...(cards.length ? cards : [node('p', 'Es wurden noch keine Songs eingereicht.')]));
}

function render() {
  for (const marker of document.querySelectorAll('[data-stage]')) {
    if (marker.dataset.stage === state.phase) marker.setAttribute('aria-current', 'step');
    else marker.removeAttribute('aria-current');
  }
  $('manage').hidden = !state.host;
  if (state.host) {
    $('progress').textContent = state.phase === 'write'
      ? state.submitted + ' von ' + state.count + ' Songs eingereicht'
      : state.voted + ' von ' + state.count + ' Gruppen haben abgestimmt';
    const control = $('phase');
    control.hidden = state.phase === 'results';
    control.textContent = state.phase === 'write' ? 'Abstimmung öffnen' : 'Abstimmung schließen';
    control.disabled = state.phase === 'write' ? state.submitted < 2 : state.voted < 1;
    renderLinks();
  }
  renderStudio();
  renderBoard();
}

async function refresh() {
  state = await request('read');
  if (selectedTeam && state.phase === 'vote') {
    const localTeam = localRequest('read', null, selectedTeam.token);
    selectedTeam.vote = localTeam.team.vote;
  }
  render();
}

function ideaPrompt() {
  const { idea, genre } = readForm();
  if (!idea.trim() || !genre.trim()) throw new Error('Tragt zuerst eine Idee und ein Genre ein.');
  return makePrompt(idea.trim(), genre.trim());
}

$('create').addEventListener('submit', (event) => {
  event.preventDefault();
  const control = event.submitter;
  perform(async () => {
    control.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(event.currentTarget));
      const room = await request('create', { count: Number(data.count), host: data.host }, '');
      location.href = roomLink(room.id, room.token);
    } finally {
      control.disabled = false;
    }
  });
});

workbench.addEventListener('input', () => perform(saveDraft));
workbench.addEventListener('submit', (event) => {
  event.preventDefault();
  if (submitting) return;
  perform(async () => {
    submitting = true;
    event.submitter.disabled = true;
    try {
      await request('song', readForm(), teamToken());
      await refresh();
      show('Song eingereicht.');
    } finally {
      submitting = false;
      event.submitter.disabled = false;
    }
  });
});

$('phase').addEventListener('click', () => perform(async () => {
  const question = state.phase === 'write' ? 'Abstimmung öffnen? Danach sind die Songs festgelegt.'
    : 'Abstimmung schließen und das Ergebnis anzeigen?';
  if (!window.confirm(question)) return;
  await request('phase', {});
  await refresh();
}));

$('chatgpt').addEventListener('click', () => perform(async () => {
  const prompt = ideaPrompt();
  $('prompt-text').value = prompt;
  $('prompt-field').hidden = false;
  $('open-chat').hidden = false;
  await copy(prompt, 'Prompt kopiert. In ChatGPT einfügen und den Songtext hierher zurückkopieren.');
}));
$('copy-lyrics').addEventListener('click', () => perform(() => copy(fields.lyrics.value, 'Songtext kopiert.')));
$('copy-genre').addEventListener('click', () => perform(() => copy(fields.genre.value, 'Genre kopiert.')));
$('generate').addEventListener('click', () => perform(async () => {
  ideaPrompt();
  if (fields.lyrics.value.trim() && !window.confirm('Den aktuellen Songtext durch einen neuen KI-Entwurf ersetzen?')) return;
  const generate = $('generate');
  generate.disabled = true;
  const label = generate.textContent;
  generate.textContent = 'Songtext wird geschrieben …';
  try {
    const { idea, genre } = readForm();
    const original = fields.lyrics.value;
    const { lyrics } = await request('generate', { idea, genre }, teamToken());
    if (fields.lyrics.value !== original && !window.confirm('Den inzwischen bearbeiteten Text durch den KI-Entwurf ersetzen?')) return;
    fields.lyrics.value = lyrics;
    saveDraft();
    show('KI-Entwurf erstellt. Ihr könnt den Songtext jetzt bearbeiten.');
  } finally {
    generate.disabled = false;
    generate.textContent = label;
  }
}));

await perform(async () => {
  if (serverParam) {
    const origin = new URL(serverParam);
    if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw new Error('Bitte eine gültige HTTPS-Adresse für den Spielserver verwenden.');
    server = new URL('/api/', origin);
    const response = await fetch(new URL('health', server), { signal: AbortSignal.timeout(6000) });
    if (!response.ok || !(await response.json()).ok) throw new Error('Der Spielserver ist derzeit nicht erreichbar.');
  } else {
    const endpoint = new URL('./api/', page);
    try {
      const response = await fetch(new URL('health', endpoint), { signal: AbortSignal.timeout(2500) });
      if (response.ok && (await response.json()).ok) server = endpoint;
    } catch {}
  }
  if (roomId) {
    await refresh();
    if (server) setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 3500);
  } else {
    $('setup-hint').textContent = server
      ? 'Erstellt die Runde und verteilt die Gruppenlinks. Jede Gruppe hat eine Stimme für einen anderen Song.'
      : 'Spielt an einem gemeinsamen Gerät. Die Moderation wechselt zwischen den Gruppen. Jede Gruppe hat eine Stimme für einen anderen Song.';
    $('host-field').hidden = !server;
    $('setup').hidden = false;
    if (!server) {
      const rooms = Object.values(JSON.parse(localStorage.getItem(storeKey) || '{}'));
      const previous = rooms.at(-1);
      if (previous) {
        const link = node('a', 'Letzte Runde öffnen', 'button');
        link.href = roomLink(previous.id, previous.token);
        $('create').append(link);
      }
    }
  }
});

import { makePrompt } from '../game.js';
import { gameServer } from './endpoint.js';

const $ = (id) => document.getElementById(id);
const page = new URL(location.href);
const room = page.searchParams.get('runde');
const access = new URLSearchParams(page.hash.slice(1)).get('zugang') || '';
const local = page.protocol === 'http:' || ['127.0.0.1', 'localhost'].includes(page.hostname);
const server = local ? page.origin : gameServer;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const panels = {
  mod: $('moderation-controls'), game: $('game-content'), results: $('results'),
  battle0: $('battle-rank-0'), battle1: $('battle-rank-1'), battleClock: $('battle-clock-list'),
  battleAnswer: $('battle-answer'), battleNav: $('battle-nav'),
  scoreboard: $('scoreboard-table'),
  suno: $('suno-versions'),
  sunoAdmin: $('suno-admin'),
  submittedPlayer: $('submitted-player'),
};
const songForm = $('song-form');
const stages = {
  lobby: 'Vorbereitung', quiz: 'Weihnachtsquiz', abc: 'Weihnachts-ABC', write: 'Songwerkstatt',
  vote: 'Song-Abstimmung', battle: 'Weihnachtsbattle', results: 'Siegerehrung',
};
const battleStatus = {
  expired: 'Zeit abgelaufen', pending: 'Antwort wird geprüft', incorrect: 'Falsche Antwort', correct: 'Richtige Antwort',
};
const battleRules = [
  'Pustet die Schneekugel über den Tisch. Die Spielleitung erfasst eure Platzierung.',
  'Rollt das Plätzchen. Die Spielleitung erfasst eure Platzierung.',
  'Die Gruppen spielen nacheinander. Ihr habt 10 Sekunden für eure Antwort. Die schnellste richtige Antwort gewinnt.',
];
const paintKeys = {};
let current;
let clockEnds;
let battleClockOffset = 0;
let requestInFlight = false;
let qrFactory;
let sunoPollAfter = 0;

function link(id, token) {
  const url = new URL('./', page);
  url.searchParams.set('runde', id);
  if (token) url.hash = new URLSearchParams({ zugang: token }).toString();
  return url.href;
}

function node(tag, value = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = value;
  element.className = className;
  return element;
}

function button(label, fn, className = '') {
  const control = node('button', label, className);
  control.type = 'button';
  control.addEventListener('click', () => run(fn));
  return control;
}

function anchor(label, href, external = false) {
  const control = node('a', label, 'button');
  control.href = href;
  if (external) {
    control.target = '_blank';
    control.rel = 'noopener';
  }
  return control;
}

function message(value) {
  $('notice').textContent = value;
  $('notice').hidden = !value;
}

async function run(action) {
  if (requestInFlight) return;
  requestInFlight = true;
  try {
    message('');
    await action();
  } catch (error) {
    message(error.message || 'Die Aktion ist fehlgeschlagen.');
    $('notice').scrollIntoView({ block: 'nearest' });
  } finally {
    requestInFlight = false;
  }
}

async function api(path, body) {
  if (!server) throw new Error('Der Spielserver für Gruppenlinks ist noch nicht verbunden.');
  const url = new URL('/api/' + path, server);
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (access) headers.Authorization = 'Bearer ' + access;
  let response;
  try {
    response = await fetch(url, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(32000) });
  } catch {
    throw new Error('Der Spielserver ist derzeit nicht erreichbar.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Der Spielserver meldet einen Fehler.');
  return result;
}

const roomPath = () => 'rooms/' + encodeURIComponent(room);
const action = async (name, data) => {
  await api(roomPath() + '/' + name, { ...data, resetCount: current.resetCount });
  await refresh();
};

function form(label, options, actionLabel, handler) {
  const form = node('form', '', 'actions');
  const item = node('label', label);
  const input = node('input');
  Object.assign(input, { required: true }, options);
  item.append(input);
  form.append(item, node('button', actionLabel));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(() => handler(input.value, input));
  });
  return form;
}

async function copy(text, label) {
  if (!text.trim()) throw new Error('Das Feld ist noch leer.');
  try {
    await navigator.clipboard.writeText(text);
    message(label);
  } catch {
    window.prompt('Bitte kopieren:', text);
  }
}

function draw(key, signature, produce) {
  const hash = JSON.stringify(signature);
  if (hash === paintKeys[key]) return;
  paintKeys[key] = hash;
  panels[key].replaceChildren(...produce());
}

function advance(title) {
  return button(title, () => action('advance', {
    phase: current.phase,
    index: current.quiz?.index,
    revealed: current.quiz?.revealed,
  }), 'primary');
}

function renderMod(state) {
  const { phase, quiz, abc, links } = state;
  $('moderation').hidden = !state.host;
  if ((!state.host || !links.length) && !$('group-qr').hidden) setGroupQrVisible(false);
  if (!state.host) return;
  const jump = $('jump');
  jump.hidden = false;
  if (jump.dataset.phase !== phase) {
    jump.dataset.phase = phase;
    const pages = Object.keys(stages);
    const index = pages.indexOf(phase);
    const select = jump.elements.namedItem('target');
    const groups = [['Zurück', pages.slice(0, index)], ['Weiter', pages.slice(index + 1)]];
    select.replaceChildren(new Option('Ziel auswählen', ''), ...groups.filter(([, items]) => items.length).map(([label, items]) => {
      const group = node('optgroup');
      group.label = label;
      group.append(...items.map((id) => new Option(stages[id], id)));
      return group;
    }));
  }
  if (!$('group-qr').hidden) renderGroupQr(links);
  const expired = abc?.ends && !abc.review && clockEnds <= Date.now();
  draw('mod', [phase, state.canChangeCount, phase === 'lobby' ? links : null, quiz?.index, quiz?.revealed, quiz?.received,
    abc?.round, Boolean(abc?.category), expired, abc?.review, abc?.entries, state.submitted, state.voted,
    state.battle?.discipline, state.battle?.active?.id, state.battle?.places, state.battle?.times], () => {
    const actions = node('div', '', 'actions');
    const output = [actions];
    if (phase === 'lobby') {
      actions.append(advance('Quiz starten'));
      const list = node('div', '', 'team-list');
      list.append(button('Beamerlink kopieren', () => copy(link(room), 'Beamerlink kopiert.')));
      for (const team of links) {
        list.append(button('Link für ' + team.name, () => copy(link(room, team.token), 'Gruppenlink kopiert.')));
      }
      output.push(list);
      if (state.canChangeCount) {
        output.push(form('Gruppenanzahl ändern', { type: 'number', min: 2, value: links.length },
          'Speichern', (value) => action('count', { count: Number(value) })));
      }
    }
    if (phase === 'quiz') {
      const title = !quiz.revealed ? 'Antwort auflösen' : quiz.index === quiz.total ? 'Quiz beenden und zum Weihnachtsduell' : 'Nächste Frage';
      actions.append(advance(title), node('span', quiz.received + ' von ' + state.count + ' Antworten'));
    }
    if (phase === 'abc') {
      if (!abc.category) {
        const label = node('label', 'Zeit pro Kategorie');
        const timing = node('select');
        for (const value of [30, 45, 60]) {
          const option = node('option', value + ' Sekunden');
          option.value = value;
          timing.append(option);
        }
        label.append(timing);
        const skip = node('input');
        skip.type = 'checkbox';
        if (abc.round === 0) {
          const option = node('label', '', 'abc-option');
          option.append(skip, node('span', 'Q, X und Y auslassen'));
          actions.append(label, option);
        } else actions.append(label);
        actions.append(button(abc.round ? 'Nächste Kategorie starten' : 'Kategorie ziehen und Zeit starten',
          () => action('abc-start', { seconds: Number(timing.value), skip: skip.checked }), 'primary'));
        if (abc.round > 0) actions.append(advance('Weihnachtsduell beenden und zum Songduell'));
      } else if (abc.review) {
        output.push(node('p', 'Wählt die Begriffe aus, die ihr streichen wollt. Alle anderen Buchstaben zählen.'));
        const review = node('div', '', 'review');
        for (const team of state.teams) {
          const group = node('div', team.name, 'subpanel');
          for (const { letter, word } of abc.entries[team.id] || []) {
            const label = node('label');
            const box = node('input');
            box.type = 'checkbox';
            box.value = team.id + ':' + letter;
            label.append(box, node('span', letter + ' · ' + word));
            group.append(label);
          }
          review.append(group);
        }
        output.push(review, button('Buchstaben werten', () => action('abc-score', {
          round: abc.round, rejected: [...review.querySelectorAll('input:checked')].map((input) => input.value),
        }), 'primary'));
      } else {
        const review = button('Begriffe prüfen', () => action('abc-review', { round: abc.round }), 'primary');
        review.disabled = !expired;
        actions.append(review);
      }
    }
    if (phase === 'write') {
      const next = advance('Abstimmung öffnen');
      next.disabled = state.submitted < 2;
      actions.append(next, node('span', state.submitted + ' von ' + state.count + ' Songs eingereicht'));
    }
    if (phase === 'vote') {
      const next = advance('Abstimmung schließen und Weihnachtsbattle öffnen');
      next.disabled = state.voted < 1;
      actions.append(next, node('span', state.voted + ' von ' + state.count + ' Stimmen'));
    }
    if (phase === 'battle' && (state.battle.discipline ?? 0) === 2) {
      const next = advance('Weihnachtsbattle abschließen und Siegerpodest anzeigen');
      const { places, times, active } = state.battle;
      next.disabled = Boolean(active) || state.teams.some(({ id }) =>
        times[id] === undefined || places.some((column) => column[id] == null));
      actions.append(next);
    }
    if (phase === 'results') actions.append(anchor('Neue Runde', './'));
    if (phase !== 'lobby') output.push(button('Links anzeigen', () => {
      const list = node('div', '', 'team-list');
      list.append(button('Beamerlink kopieren', () => copy(link(room), 'Beamerlink kopiert.')));
      for (const team of current.links) list.append(button(team.name, () => copy(link(room, team.token), 'Gruppenlink kopiert.')));
      if (panels.mod.querySelector('.team-list')) panels.mod.querySelector('.team-list').remove();
      else panels.mod.append(list);
    }));
    return output;
  });
}

function renderGroupQr(links) {
  const signature = JSON.stringify(links);
  if (paintKeys.groupQr === signature) return;
  const cards = links.map((team) => {
    const qr = qrFactory(0, 'M');
    qr.addData(link(room, team.token), 'Byte');
    qr.make();
    const photo = node('img');
    photo.src = qr.createDataURL(6, 24);
    photo.alt = 'QR-Code für ' + team.name;
    const card = node('figure', '', 'qr-card');
    card.append(photo, node('figcaption', team.name));
    return card;
  });
  $('group-qr-cards').replaceChildren(...cards);
  paintKeys.groupQr = signature;
}

function setGroupQrVisible(visible) {
  $('group-qr').hidden = !visible;
  $('toggle-group-qr').textContent = visible ? 'Gruppen-QR-Codes ausblenden' : 'Gruppen-QR-Codes anzeigen';
  $('toggle-group-qr').setAttribute('aria-expanded', String(visible));
  if (!visible) {
    $('group-qr-cards').replaceChildren();
    delete paintKeys.groupQr;
  }
}

function songCards(state) {
  const grid = node('div', '', 'songs');
  for (const song of state.songs) {
    const card = node('article', '', 'song');
    const controls = node('div', '', 'actions');
    if (state.phase === 'vote' && state.team && !state.team.vote && state.team.id !== song.id) {
      controls.append(button('Stimme abgeben', () => {
        if (window.confirm('Für „' + song.title + '“ abstimmen?')) return action('vote', { id: song.id });
      }, 'primary'));
    }
    if (state.team?.vote === song.id) controls.append(node('span', 'Eure Wahl', 'gold'));
    card.append(node('h3', song.title), node('p', song.name + ' · ' + song.genre), songPlayer(song), controls);
    grid.append(card);
  }
  return grid;
}

const sunoSongId = (url) => /^https:\/\/(?:www\.)?suno\.com\/song\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?=[/?#]|$)/i.exec(url)?.[1];
const sunoApprovalKey = 'spielabend.sunoApproval';

function sunoPlayback(song) {
  const songId = sunoSongId(song.url);
  if (!songId) return node('p', 'Für die Wiedergabe wird ein vollständiger Suno-Songlink benötigt.');
  const player = node('iframe', '', 'suno-player');
  player.src = 'https://suno.com/embed/' + songId;
  player.title = 'Suno-Player für ' + song.title;
  player.referrerPolicy = 'no-referrer';
  player.loading = 'lazy';
  player.allow = 'encrypted-media';
  player.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  return player;
}

function songPlayer(song) {
  if (!song.audio) return sunoPlayback(song);
  const player = node('audio');
  player.controls = true;
  player.preload = 'none';
  player.src = song.audio;
  player.setAttribute('aria-label', song.title + ' anhören');
  player.addEventListener('error', () => player.replaceWith(sunoPlayback(song)), { once: true });
  player.style.maxWidth = '100%';
  return player;
}

function renderSuno(state) {
  const job = state.suno;
  $('suno-direct').hidden = !job || state.phase !== 'write';
  if ($('suno-direct').hidden) return;
  const pending = job.confirmed && (!job.clips.length || job.clips.some((clip) => clip.status === 'pending'));
  $('suno-create').hidden = job.confirmed;
  $('suno-create').textContent = job.started ? 'Suno-Auftrag erneut prüfen' : 'Song mit Suno erstellen';
  $('suno-status').hidden = !pending;
  draw('suno', [job, state.team?.song?.url], () => {
    if (!job.started) return [];
    if (!job.confirmed) return [node('p', 'Der Auftrag wurde vorbereitet. Bei einem Verbindungsfehler könnt ihr ihn erneut prüfen.')];
    if (!job.clips.length) return [node('p', 'Suno erstellt euren Song …')];
    return job.clips.map((clip, index) => {
      const card = node('div', '', 'subpanel');
      card.append(node('h4', 'Version ' + (index + 1) + ' · ' + clip.title));
      if (clip.status === 'pending') card.append(node('p', 'Wird erstellt …'));
      else if (clip.status === 'failed') card.append(node('p', 'Diese Version konnte nicht erstellt werden.'));
      else {
        card.append(songPlayer(clip));
        const row = node('div', '', 'actions');
        const selected = clip.url === state.team?.song?.url;
        const submit = button(selected ? 'Eingereicht' : 'Diese Version einreichen', async () => {
          await action('suno-select', { id: clip.id });
          message('Diese Version ist für die Abstimmung eingereicht.');
        }, 'primary');
        submit.disabled = selected;
        row.append(submit);
        card.append(row);
      }
      return card;
    });
  });
}

function sunoApproval(value) {
  let url;
  try { url = new URL(value.trim()); } catch {}
  const approvalRoom = url?.searchParams.get('runde');
  const approvalToken = new URLSearchParams(url?.hash.slice(1)).get('zugang');
  const layout = new URL('./', page);
  if (url?.origin !== layout.origin || url?.pathname !== layout.pathname || !approvalRoom || !approvalToken) {
    throw new Error('Füge den vollständigen Admin-Link einer bereits für Suno freigegebenen Runde ein.');
  }
  return { approvalRoom, approvalToken };
}

function sunoEnableControls() {
  const remembered = () => {
    try { return JSON.parse(localStorage.getItem(sunoApprovalKey)); } catch { return null; }
  };
  const source = node('input');
  Object.assign(source, { type: 'password', autocomplete: 'off', maxLength: 400 });
  const sourceLabel = node('label', 'Einmalig auf diesem Gerät: Admin-Link einer freigegebenen Runde');
  sourceLabel.append(source);
  const showSource = (show) => { sourceLabel.hidden = !show; source.required = show; };
  const approval = form('Adminpasswort', { type: 'password', inputMode: 'numeric', autocomplete: 'off', maxLength: 160 }, 'Freigeben', async (pin, input) => {
    const proof = source.value.trim() ? sunoApproval(source.value) : remembered();
    input.value = '';
    try { await action('suno-enable', { ...proof, pin }); }
    catch (error) {
      if (error.message.startsWith('Verwende den Admin-Link')) showSource(true);
      throw error;
    }
    localStorage.setItem(sunoApprovalKey, JSON.stringify(proof));
    message('Die direkte Song-Erstellung ist jetzt freigeschaltet.');
  });
  approval.insertBefore(sourceLabel, approval.lastElementChild);
  approval.hidden = true;
  const enable = button('Song-Erstellung freigeben', () => {
    showSource(!remembered());
    approval.hidden = false;
    approval.querySelector('input').focus();
  }, 'primary');
  return [enable, approval];
}

function renderSunoAdmin(state) {
  if (state.host && state.sunoCanApprove && !paintKeys.sunoApproval) {
    localStorage.setItem(sunoApprovalKey, JSON.stringify({ approvalRoom: room, approvalToken: access }));
    paintKeys.sunoApproval = true;
  }
  const visible = state.host && ['lobby', 'write'].includes(state.phase) && state.sunoEnabled !== undefined;
  panels.sunoAdmin.hidden = !visible;
  if (!visible) return;
  const signature = state.sunoEnabled ? [state.phase, state.sunoJobs, state.teams, state.songs.map((song) => song.id)] : [state.phase, false];
  draw('sunoAdmin', signature, () => {
    if (!state.sunoEnabled) {
      return [node('h3', 'Songwerkstatt · Direkte Song-Erstellung nicht freigeschaltet'),
        node('p', 'Nach der Freigabe kann jede Gruppe einen Songauftrag über dein Suno-Guthaben starten.'),
        ...sunoEnableControls()];
    }
    const submitted = new Set(state.songs.map((song) => song.id));
    const rows = state.teams.map((team) => {
      const job = state.sunoJobs?.find((entry) => entry.id === team.id);
      const status = !job?.started ? 'kein Auftrag' : !job.confirmed ? 'Auftrag vorbereitet, noch nicht bestätigt'
        : job.pending ? 'Suno erstellt …' : job.ready + ' Version(en) fertig';
      return [team.name, status, submitted.has(team.id) ? 'ja' : 'nein'];
    });
    return [node('h3', 'Songwerkstatt · Direkte Song-Erstellung freigeschaltet'),
      node('p', 'Pro Gruppe ist ein Suno-Auftrag möglich. Ein Reset entfernt die Vorschläge und gibt einen neuen Auftrag pro Gruppe frei.'),
      scoreTable(['Gruppe', 'Suno-Auftrag', 'Eingereicht'], rows)];
  });
}

function renderSubmitted(state) {
  const song = state.phase === 'write' ? state.team?.song : null;
  panels.submittedPlayer.hidden = !song;
  draw('submittedPlayer', [song], () => song ? [node('p', 'Eingereicht: ' + song.title + ' · ' + song.genre), songPlayer(song)] : []);
}

function renderQuiz(state) {
  const { quiz, team } = state;
  const group = quiz.kind === 'choice' ? 'Weihnachtliche Fragen' : quiz.kind === 'emoji' ? 'Emoji-Lieder' : 'Schätzfragen zur JPS';
  const output = [node('p', group + ' · Frage ' + quiz.index + ' von ' + quiz.total, 'eyebrow'),
    node('p', quiz.q, 'quiz-question')];
  if (quiz.image && /^emoji-[1-5]\.png$/.test(quiz.image)) {
    const image = node('img', '', 'emoji');
    image.alt = 'Emoji-Bildrätsel zur aktuellen Frage';
    import('./' + quiz.image.replace('.png', '.js')).then((asset) => { image.src = asset.default; })
      .catch(() => { image.alt = 'Das Emoji-Rätsel konnte nicht geladen werden.'; });
    output.push(image);
  }
  const answer = (value) => action('answer', { index: quiz.index, answer: value });
  if (quiz.options) {
    const options = node('div', '', 'quiz-options');
    quiz.options.forEach((value, i) => {
      const item = button(value, () => answer(i), quiz.given === i ? 'picked' : '');
      item.disabled = !team || quiz.given !== null || quiz.revealed;
      options.append(item);
    });
    output.push(options);
  } else if (team && quiz.given === null && !quiz.revealed) {
    const estimate = quiz.kind === 'estimate';
    output.push(form(estimate ? 'Eure Schätzung' : 'Euer Liedtitel',
      estimate ? { type: 'number', min: 0, max: 10000000 } : { type: 'text', maxLength: 100 },
      'Antwort abgeben', (value) => answer(estimate ? Number(value) : value)));
  }
  if (quiz.revealed) output.push(node('p', 'Auflösung · ' + quiz.solution, 'gold'));
  if (team && quiz.given !== null) output.push(node('p',
    'Eure Antwort · ' + (quiz.options ? quiz.options[quiz.given] : quiz.given)));
  return output;
}

function renderAbc(state) {
  const { abc, team } = state;
  const output = [];
  if (!abc.category) output.push(node('p', 'Findet Begriffe zur gezogenen Kategorie. Jeder Anfangsbuchstabe A–Z zählt über das ganze Spiel hinweg einmal.'));
  else {
    output.push(node('p', 'Runde ' + abc.round, 'eyebrow'), node('p', abc.category, 'quiz-question'));
    if (abc.review) output.push(node('p', 'Die Spielleitung prüft die Begriffe.'));
    else {
      const timer = node('div', '', 'clock');
      timer.id = 'timer';
      timer.setAttribute('role', 'timer');
      output.push(timer);
      if (team && !abc.full && !abc.finished && clockEnds > Date.now()) {
        output.push(form('Begriff zur Kategorie', { type: 'text', maxLength: 60, autocomplete: 'off' },
          'Eintragen', async (value) => {
            await action('word', { round: abc.round, word: value });
            $('game-content').querySelector('input')?.focus();
          }));
      }
    }
  }
  if (team) {
    if (abc.finished || abc.full) {
      output.push(node('p', 'Merry Merry Christmas!', 'abc-complete'));
      if (!abc.finished) output.push(node('p', 'Alle Buchstaben sind belegt. Die Spielleitung prüft eure Begriffe.'));
    }
    const scored = new Set(abc.letters);
    const provisional = new Set(abc.words.map((word) => word.letter));
    const letters = node('div', '', 'letters');
    for (const letter of alphabet) {
      if (scored.has(letter)) continue;
      const skipped = abc.skip && ['Q', 'X', 'Y'].includes(letter);
      const used = provisional.has(letter);
      const badge = node('span', letter, used ? 'letter used' : 'letter');
      badge.title = skipped ? 'Ausgenommen' : used ? 'Belegt' : 'Frei';
      if (skipped) badge.classList.add('skipped');
      letters.append(badge);
    }
    output.push(node('p', abc.letters.length + ' von ' + abc.goal + ' Buchstaben gewertet'), letters);
    if (abc.words.length) {
      const words = node('div', '', 'abc-words');
      for (const word of abc.words) {
        words.append(button(word.word + ' ×', () => action('word-remove', { round: abc.round, letter: word.letter })));
        words.lastElementChild.setAttribute('aria-label', word.word + ' streichen');
      }
      output.push(node('p', 'Eure Begriffe für diese Kategorie'), words);
    }
  } else {
    output.push(node('p', abc.counts.map((entry) => entry.name + ' · ' + entry.count).join(' | ')));
    if (abc.projector) {
      const proposed = node('div', '', 'review');
      for (const { name, words } of abc.projector.groups) {
        const card = node('section', '', 'subpanel');
        card.append(node('h4', name));
        if (words.length) {
          const list = node('ul');
          list.append(...words.map((word) => node('li', word)));
          card.append(list);
        } else card.append(node('p', 'Keine Begriffe eingereicht'));
        proposed.append(card);
      }
      const category = abc.category ? '' : ' · ' + abc.projector.category;
      output.push(node('h3', 'Vorgeschlagene Begriffe' + category), proposed);
    }
  }
  return output;
}

function renderGame(state) {
  const { phase, quiz, abc, team } = state;
  const labels = {
    lobby: 'Die Gruppen', quiz: 'Weihnachtsquiz', abc: 'Weihnachtsduell · Weihnachts-ABC',
    write: 'Eingereichte Songs', vote: 'Hören & wählen', results: 'Die Songs',
  };
  $('game').hidden = phase === 'battle' || (phase === 'write' && Boolean(team));
  if (phase === 'battle') return;
  $('game-title').textContent = labels[phase];
  if (phase === 'quiz') draw('game', [phase, quiz.index, quiz.revealed, quiz.given, team?.id], () => renderQuiz(state));
  else if (phase === 'abc') draw('game', [phase, abc.round, Boolean(abc.category), abc.review, abc.letters,
    abc.words, abc.skip, abc.finished, !team && abc.counts, abc.projector, clockEnds > Date.now()], () => renderAbc(state));
  else if (phase === 'lobby') draw('game', [phase, state.teams], () => {
    const list = node('div', '', 'team-list');
    list.append(...state.teams.map((entry) => node('span', entry.name, 'team-tag')));
    return [node('p', 'Die Runde beginnt, sobald die Spielleitung das Quiz öffnet.'), list];
  });
  else draw('game', [phase, state.songs, team?.vote], () => {
    const output = [];
    if (phase === 'write') output.push(node('p', state.submitted + ' Songs sind bereits im Rennen.'));
    if (phase === 'vote') output.push(node('p', team?.vote ? 'Eure Stimme ist gezählt.'
      : team ? 'Jede Gruppe hat eine Stimme für einen anderen Song.' : 'Gestimmt wird über die Gruppenlinks.'));
    output.push(songCards(state));
    return output;
  });
}

function elapsed(ms) {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  return String(Math.floor(tenths / 600)).padStart(2, '0') + ':'
    + String(Math.floor(tenths / 10) % 60).padStart(2, '0') + ',' + (tenths % 10);
}

function renderBattle(state) {
  const { battle, teams, host, team } = state;
  $('battle').hidden = !battle;
  if (!battle) return;
  const discipline = battle.discipline ?? 0;
  $('battle-discipline-title').textContent = (discipline + 1) + '. ' + battle.titles[discipline];
  $('battle-rules').textContent = battleRules[discipline];
  panels.battleNav.hidden = !host;
  draw('battleNav', [discipline, host], () => host ? battle.titles.map((title, index) => {
    const link = button((index + 1) + '. ' + title, () => action('battle-page', { from: discipline, discipline: index }));
    if (discipline === index) {
      link.setAttribute('aria-current', 'step');
      link.disabled = true;
    }
    return link;
  }) : []);
  const playerForm = $('battle-player');
  playerForm.hidden = !team;
  if (team) {
    const name = playerForm.elements.namedItem('name');
    if (playerForm.dataset.discipline !== String(discipline) || name !== document.activeElement) {
      name.value = battle.player;
      playerForm.dataset.discipline = discipline;
    }
  }
  for (const index of [0, 1]) panels['battle' + index].hidden = !host || discipline !== index;
  $('battle-time-page').hidden = discipline !== 2;
  if (discipline !== 2) {
    if (host) renderBattlePlacement(battle, teams, discipline);
    return;
  }
  $('battle-projector').hidden = host || Boolean(team);
  const timedTeam = teams.find(({ id }) => id === battle.timer?.id);
  $('battle-projector-team').textContent = timedTeam?.name || 'Bereit für die nächste Gruppe';
  const attempt = battle.active?.id === team?.id ? battle.active?.started : null;
  panels.battleAnswer.hidden = !team;
  draw('battleAnswer', [team?.id, attempt, battle.answerStatus, battle.times[team?.id]], () => {
    if (!team) return [];
    if (attempt != null) {
      const answerForm = form('Eure Antwort', { maxLength: 120, autocomplete: 'off' }, 'Antwort abschicken',
        (answer) => action('battle-answer', { answer, attempt }));
      answerForm.dataset.battleDeadline = battle.active.ends;
      return [answerForm];
    }
    const status = battleStatus[battle.answerStatus];
    return [node('p', status || (battle.times[team?.id] === undefined ? 'Wartet, bis die Spielleitung euren Timer startet.' : 'Eure Runde ist beendet.'))];
  });
  draw('battleClock', [teams, host, battle.active, battle.times, battle.players, battle.answers], () => {
    return teams.map((group) => {
      const id = group.id;
      const isActive = battle.active?.id === id;
      const duration = battle.times[id];
      const answer = battle.answers[id];
      const row = node('div', '', 'battle-timer');
      const player = battle.players?.[id];
      const label = node('strong', group.name + (player ? ' · ' + player : ''));
      const clock = node('span', duration > 0 ? elapsed(duration)
        : battleStatus[answer?.status] || (duration === 0 ? 'Ausgesetzt' : '–'), 'battle-time');
      if (isActive) {
        clock.dataset.battleDeadline = battle.active.ends;
        clock.setAttribute('role', 'timer');
      }
      row.append(label, clock);
      if (host) {
        const tools = node('div', '', 'actions');
        if (isActive) {
          const attempt = battle.active.started;
          const stop = button('Stopp · mündlich richtig', () => action('battle-stop', { id, attempt }), 'primary');
          stop.dataset.battleDeadline = battle.active.ends;
          tools.append(stop);
        } else if (answer?.status === 'pending') {
          tools.append(node('span', answer.text));
          for (const correct of [true, false]) {
            tools.append(button(correct ? 'Richtig' : 'Falsch', () => action('battle-score', { id, attempt: answer.attempt, correct })));
          }
        } else if (duration !== undefined) {
          const reset = button('Zurücksetzen', () => {
            if (window.confirm('Ergebnis für „' + group.name + '“ zurücksetzen?')) return action('battle-clear', { id });
          });
          reset.disabled = Boolean(battle.active);
          tools.append(reset);
        } else {
          const start = button('Start', () => action('battle-start', { id }), 'primary');
          const skip = button('Aussetzen', () => action('battle-skip', { id }));
          start.disabled = skip.disabled = Boolean(battle.active);
          tools.append(start, skip);
        }
        row.append(tools);
      }
      return row;
    });
  });
}

function renderBattlePlacement(battle, teams, discipline) {
  const saved = battle.places[discipline];
  const key = 'battle' + discipline;
  draw(key, [teams, saved], () => {
    const placement = node('form', '', 'battle-placement');
    placement.append(node('p', 'Gebt den Platz jeder Gruppe ein. 0 bedeutet „nicht angetreten“.'));
    const fields = node('div', '', 'battle-grid');
    const ranks = [];
    for (const group of teams) {
      const label = node('label');
      const name = node('span');
      name.dataset.battleTeam = group.id;
      const field = node('input');
      Object.assign(field, { type: 'number', min: 0, max: teams.length, placeholder: 'Platz', value: saved[group.id] ?? '' });
      label.append(name, field);
      fields.append(label);
      ranks.push(field);
    }
    placement.append(fields, node('button', 'Plätze speichern'));
    placement.addEventListener('submit', (event) => {
      event.preventDefault();
      run(async () => {
        await action('battle-places', { discipline, ranks: ranks.map((field) => field.value === '' ? null : Number(field.value)) });
        message('Plätze für „' + battle.titles[discipline] + '“ gespeichert.');
      });
    });
    return [placement];
  });
  for (const [index, name] of panels[key].querySelectorAll('[data-battle-team]').entries()) {
    const player = battle.players?.[teams[index].id];
    name.textContent = teams[index].name + (player ? ' · ' + player : '');
  }
}

function scoreTable(headers, rows) {
  const table = node('table', '', 'rank');
  const head = node('tr');
  for (const title of headers) {
    const cell = node('th', title);
    cell.scope = 'col';
    head.append(cell);
  }
  table.createTHead().append(head);
  const body = table.createTBody();
  for (const values of rows) {
    const tr = body.insertRow();
    for (const value of values) tr.insertCell().textContent = value;
  }
  return table;
}

function rankTable(rows, header, showTime = false) {
  return scoreTable(['Platz', 'Gruppe', ...(showTime ? ['Zeit'] : []), header], rows.map((row) => {
    const time = row.duration > 0 ? elapsed(row.duration) : battleStatus[row.status] || 'Ausgesetzt';
    return [row.place ?? '–', row.name, ...(showTime ? [time] : []), row.score];
  }));
}

function renderScoreboard(state) {
  const { scoreboard, results } = state;
  $('scoreboard').hidden = !state.host || !scoreboard;
  if (!scoreboard) return;
  draw('scoreboard', [scoreboard, Boolean(results)], () => [scoreTable(
    ['Platz', 'Gruppe', 'Quizpunkte', 'ABC-Buchstaben', 'Songstimmen', 'Battle-Punkte', results ? 'Gesamtpunkte' : 'Gesamt (vorläufig)'],
    scoreboard.map(({ place, name, quiz, abc, song, battle, score }) => [score > 0 ? place : '–', name, quiz, abc, song, battle, score]),
  )]);
}

function renderResults(state) {
  $('standings').hidden = !state.games.length;
  $('standing-title').textContent = state.results ? 'Siegerpodest' : 'Spielwertung';
  draw('results', [state.games, state.results], () => {
    const output = [];
    if (state.results) {
      output.push(node('p', 'Pro Spiel zählen Platz 1, 2 und 3 mit 3, 2 und 1 Punkten für die Gesamtwertung. Gleichstände teilen sich den Platz.'));
      const podium = node('div', '', 'podium');
      for (const place of [1, 2, 3]) {
        const group = state.results.filter((entry) => entry.place === place && entry.score > 0);
        if (!group.length) continue;
        const column = node('div', '', 'place');
        column.dataset.place = place;
        column.append(node('b', place + '. Platz'), node('div', group.map((entry) => entry.name).join(' · ')),
          node('div', group[0].score + ' Punkte'));
        podium.append(column);
      }
      output.push(podium, rankTable(state.results, 'Gesamtpunkte'));
    }
    for (const game of state.games) {
      const block = node('details');
      const winners = game.rows.filter((row) => row.place === 1 && row.score > 0).map((row) => row.name);
      block.append(node('summary', game.name + ' · ' + (winners.length ? winners.join(' & ') : 'keine gewerteten Punkte')),
        rankTable(game.rows, game.label));
      for (const [index, discipline] of (game.disciplines || []).entries()) {
        block.append(node('h3', discipline.title), rankTable(discipline.rows, 'Punkte', index === 2));
      }
      output.push(block);
    }
    return output;
  });
}

function draftKey() {
  const key = 'spielabend.draft.' + room + '.' + current.team.id;
  return current.resetCount ? key + '.' + current.resetCount : key;
}
function formValues() { return Object.fromEntries(new FormData(songForm)); }

function render(state) {
  document.body.classList.toggle('compact', Boolean(room));
  for (const step of document.querySelectorAll('[data-stage]')) {
    if (step.dataset.stage === (state.phase === 'vote' ? 'write' : state.phase)) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  }
  $('team-panel').hidden = !state.team || state.phase === 'results';
  const teamName = $('team').elements.namedItem('name');
  if (state.team && teamName !== document.activeElement) teamName.value = state.team.name;
  $('studio').hidden = state.phase !== 'write' || !state.team;
  if (!$('studio').hidden) {
    const submitted = $('submitted');
    submitted.textContent = state.team.song ? 'Song eingereicht.' : '';
    submitted.hidden = !state.team.song;
    $('generate').hidden = !state.ai;
    $('chatgpt').hidden = state.ai;
    $('suno-off').hidden = Boolean(state.suno);
    $('suno-manual').hidden = false;
    if (!state.suno && !paintKeys.studio) $('suno-manual').open = true;
    if (!paintKeys.studio) {
      const draft = JSON.parse(localStorage.getItem(draftKey()) || '{}');
      for (const [name, value] of Object.entries({ ...state.team.song, ...draft })) {
        const field = songForm.elements.namedItem(name);
        if (field) field.value = value;
      }
      paintKeys.studio = 'ready';
    }
  }
  renderMod(state);
  renderScoreboard(state);
  renderGame(state);
  renderBattle(state);
  renderSuno(state);
  renderSunoAdmin(state);
  renderSubmitted(state);
  renderResults(state);
  tick();
}

function tick() {
  const timerState = current?.battle?.timer;
  if (current?.battle?.discipline === 2 && !$('battle-projector').hidden) {
    const now = Date.now() + battleClockOffset;
    const running = timerState?.ends != null;
    const remaining = running ? timerState.ends - now : 0;
    const duration = running ? Math.min(now, timerState.ends) - timerState.started : timerState?.duration || 0;
    $('battle-projector-clock').textContent = elapsed(duration);
    $('battle-projector-status').textContent = running && remaining > 0 ? Math.ceil(remaining / 1000) + ' s verbleiben'
      : (running || timerState?.expired) ? 'Zeit abgelaufen' : timerState ? 'Gestoppt' : '10 Sekunden Antwortzeit';
  }
  for (const element of $('battle').querySelectorAll('[data-battle-deadline]')) {
    const remaining = Number(element.dataset.battleDeadline) - (Date.now() + battleClockOffset);
    const label = remaining > 0 ? Math.ceil(remaining / 1000) + ' s' : 'Zeit abgelaufen';
    if (element.matches('form')) {
      for (const field of element.elements) field.disabled = remaining <= 0;
    } else if (element.matches('button')) element.disabled = remaining <= 0;
    else element.textContent = label;
  }
  const timer = $('timer');
  if (!timer) return;
  const seconds = Math.max(0, Math.ceil((clockEnds - Date.now()) / 1000));
  timer.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  if (!seconds) {
    renderMod(current);
    renderGame(current);
  }
}

let refreshId = 0;
async function refresh() {
  const seq = ++refreshId;
  const state = await api(roomPath());
  if (seq !== refreshId) return;
  if (current && state.resetCount !== current.resetCount) {
    for (const key of Object.keys(paintKeys)) delete paintKeys[key];
    songForm.reset();
    $('battle-player').reset();
    $('prompt-field').hidden = true;
    $('open-chat').hidden = true;
  }
  current = state;
  battleClockOffset = state.battle ? state.battle.now - Date.now() : 0;
  clockEnds = Date.now() + (state.abc?.remaining || 0);
  render(state);
}

$('create').addEventListener('submit', (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.target));
  run(async () => {
    const created = await api('rooms', { count: Number(values.count), host: values.host });
    const url = link(created.id, created.token);
    localStorage.setItem('spielabend.resume', url);
    location.href = url;
  });
});

$('team').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = new FormData(event.target).get('name');
  run(async () => { await action('name', { name }); message('Gruppenname gespeichert.'); });
});

$('jump').addEventListener('submit', (event) => {
  event.preventDefault();
  const phase = current.phase;
  const target = new FormData(event.target).get('target');
  if (target) run(() => action('jump', { phase, target }));
});

$('reset-round').addEventListener('click', () => {
  if (!window.confirm('Spielrunde wirklich zurücksetzen? Alle Antworten, Wertungen und bisherigen Songvorschläge dieser Runde werden gelöscht. Gruppenlinks und Gruppennamen bleiben gültig.')) return;
  run(async () => {
    await action('reset', {});
    message('Die Spielrunde wurde zurückgesetzt.');
  });
});

$('battle-player').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = new FormData(event.target).get('name');
  const discipline = current.battle.discipline;
  run(async () => {
    await action('battle-player', { name, discipline });
    message('Person für diese Disziplin gespeichert.');
  });
});

$('suno-create').addEventListener('click', () => run(async () => {
  const { title, genre, lyrics } = formValues();
  if (!current.suno.started) {
    if (![title, genre, lyrics].every((value) => value.trim())) throw new Error('Tragt zuerst Songtitel, Genre und Liedtext ein.');
    if (!window.confirm('Euren Song jetzt über das Suno-Konto der Spielleitung erstellen?')) return;
  }
  $('suno-create').disabled = true;
  try {
    await action('suno-create', { title, genre, lyrics });
    message('Suno hat euren Auftrag angenommen.');
  } finally {
    $('suno-create').disabled = false;
  }
}));
$('suno-status').addEventListener('click', () => run(async () => {
  sunoPollAfter = Date.now() + 12000;
  await action('suno-status', {});
}));

$('toggle-group-qr').addEventListener('click', () => run(async () => {
  if (!$('group-qr').hidden) return setGroupQrVisible(false);
  if (!current?.host || !current.links.length) return;
  qrFactory ||= (await import('./qrcode-vendor.js')).qrcode;
  renderGroupQr(current.links);
  setGroupQrVisible(true);
  $('group-qr').scrollIntoView({ block: 'nearest' });
}));
$('print-group-qr').addEventListener('click', () => window.print());

songForm.addEventListener('input', () => localStorage.setItem(draftKey(), JSON.stringify(formValues())));
songForm.addEventListener('submit', (event) => {
  event.preventDefault();
  // Die Eingabetaste löst nie einen Suno-Auftrag aus; dafür gibt es nur den eigenen Button mit Rückfrage.
  run(async () => {
    const data = formValues();
    if (!data.url?.trim()) {
      $('suno-manual').open = true;
      throw new Error(current.suno ? 'Für die direkte Erstellung den Button „Song mit Suno erstellen“ nutzen. Zum Einreichen per Link den Suno-Songlink eintragen.'
        : 'Tragt den vollständigen Suno-Songlink ein, um euren Song einzureichen.');
    }
    if (!sunoSongId(data.url)) {
      throw new Error('Gebt den vollständigen Suno-Songlink ein, damit der Song hier abgespielt werden kann.');
    }
    await action('song', { url: data.url, title: data.title, genre: data.genre });
    message('Euer Song ist für die Abstimmung eingereicht.');
  });
});
const songValue = (name) => songForm.elements.namedItem(name).value;
$('generate').addEventListener('click', () => run(async () => {
  const idea = songValue('idea').trim();
  const genre = songValue('genre').trim();
  const lyrics = songForm.elements.namedItem('lyrics');
  const initial = lyrics.value;
  if (!idea || !genre) throw new Error('Tragt zuerst eine Idee und ein Genre ein.');
  if (initial.trim() && !window.confirm('Den Songtext durch einen neuen KI-Entwurf ersetzen?')) return;
  const control = $('generate');
  control.disabled = true;
  control.textContent = 'Songtext wird geschrieben …';
  try {
    const resetCount = current.resetCount;
    const result = await api(roomPath() + '/generate', { idea, genre, resetCount });
    await refresh();
    if (current.resetCount !== resetCount) return;
    if (lyrics.value !== initial && !window.confirm('Den inzwischen bearbeiteten Text durch den KI-Entwurf ersetzen?')) return;
    lyrics.value = result.lyrics;
    localStorage.setItem(draftKey(), JSON.stringify(formValues()));
    message('KI-Entwurf erstellt. Ihr könnt den Songtext jetzt bearbeiten.');
  } finally {
    control.disabled = false;
    control.textContent = 'KI-Songtext erstellen';
  }
}));
$('chatgpt').addEventListener('click', () => run(() => {
  const idea = songValue('idea').trim();
  const genre = songValue('genre').trim();
  if (!idea || !genre) throw new Error('Tragt zuerst eine Idee und ein Genre ein.');
  const prompt = makePrompt(idea, genre);
  $('prompt-field').hidden = false;
  $('open-chat').hidden = false;
  $('prompt-text').value = prompt;
  return copy(prompt, 'Prompt kopiert. In ChatGPT einfügen und den Songtext hierher zurückkopieren.');
}));

if (room) {
  await run(refresh);
  let nextPoll = 0;
  let polling = false;
  setInterval(async () => {
    if (document.hidden || requestInFlight || polling || Date.now() < nextPoll) return;
    nextPoll = Date.now() + (current?.phase === 'battle' ? 500 : 2000);
    polling = true;
    try {
      await refresh();
      if (!$('suno-status').hidden && !$('suno-direct').hidden && Date.now() >= sunoPollAfter) {
        sunoPollAfter = Date.now() + 12000;
        await action('suno-status', {});
      }
    } catch {} finally { polling = false; }
  }, 500);
  setInterval(tick, 100);
} else {
  $('landing').hidden = false;
  if (!server) message('Die Spielseite ist vorbereitet. Der Spielserver für Gruppenlinks ist noch nicht verbunden.');
  const last = localStorage.getItem('spielabend.resume');
  if (last && last.startsWith(new URL('./', page).href)) $('resume').append(anchor('Vorige Runde öffnen', last));
}

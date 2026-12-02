import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { changeRoom, fail, newRoom, viewRoom } from './game.js';

const port = Number(process.env.PORT ?? 8787);
const gitHubOrigin = 'https://rauchclemens.github.io';
const configuredHostCode = process.env.HOST_CODE;
if (configuredHostCode && configuredHostCode.length < 16) {
  throw new Error('Der Moderationscode muss mindestens 16 Zeichen haben.');
}
const hostCode = configuredHostCode || randomBytes(14).toString('base64url');
const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const file = process.env.SONGDUELL_DB || new URL('./.data/rooms.sqlite', import.meta.url);
const path = typeof file === 'string' ? resolve(file) : file;
mkdirSync(typeof path === 'string' ? dirname(path) : new URL('.', path), { recursive: true });

const db = new DatabaseSync(path);
db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, state TEXT NOT NULL)');
const getRoom = db.prepare('SELECT state FROM rooms WHERE id = ?');
const saveRoom = db.prepare('INSERT INTO rooms VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state');
const activeGenerations = new Set();
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/game.js', ['game.js', 'text/javascript']],
]);

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function bodyOf(request) {
  let value = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    value += chunk;
    if (Buffer.byteLength(value) > 16000) fail('Die Eingabe ist zu lang.', 413);
  }
  try {
    const data = JSON.parse(value);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  fail('Das Eingabeformat ist ungültig.');
}

function checkHost(code) {
  const provided = Buffer.from(typeof code === 'string' ? code : '');
  const expected = Buffer.from(hostCode);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    fail('Der Moderationscode stimmt nicht.', 403);
  }
}

function withRoom(id, update) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const record = getRoom.get(id);
    if (!record) fail('Diese Spielrunde wurde nicht gefunden.', 404);
    const room = JSON.parse(record.state);
    const outcome = update(room);
    saveRoom.run(room.id, JSON.stringify(room));
    db.exec('COMMIT');
    return outcome;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function writeLyrics(prompt) {
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: prompt, max_output_tokens: 1100, store: false }),
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) throw new Error('OpenAI HTTP ' + response.status);
    const result = await response.json();
    const lyrics = result.output?.flatMap((item) => item.content || [])
      .filter((item) => item.type === 'output_text').map((item) => item.text).join('\n').trim();
    if (result.status !== 'completed' || !lyrics || lyrics.length > 5000) throw new Error('Ungültiger Songtext');
    return lyrics;
  } catch (error) {
    console.error(error.message);
    fail('Die KI konnte gerade keinen Songtext schreiben. Versucht es erneut oder verwendet den ChatGPT-Prompt.', 502);
  }
}

async function generate(id, token, body) {
  if (!apiKey) fail('Die KI ist für diese Runde nicht eingerichtet.', 503);
  if (activeGenerations.has(token)) fail('Für diese Gruppe läuft bereits eine Anfrage.', 409);
  const prompt = withRoom(id, (room) => changeRoom(room, token, 'generate', body));
  activeGenerations.add(token);
  try {
    return { lyrics: await writeLyrics(prompt) };
  } catch (error) {
    withRoom(id, (room) => { room.teams.find((team) => team.token === token).generations--; });
    throw error;
  } finally {
    activeGenerations.delete(token);
  }
}

const server = createServer(async (request, response) => {
  try {
    let path = new URL(request.url, 'http://localhost').pathname;
    if (path === '/weihnachtsfeier') {
      response.writeHead(308, { Location: '/weihnachtsfeier/' });
      return response.end();
    }
    if (path.startsWith('/weihnachtsfeier/')) path = path.slice('/weihnachtsfeier'.length);
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    if (path.startsWith('/api/')) {
      if (request.headers.origin === gitHubOrigin) {
        response.setHeader('Access-Control-Allow-Origin', gitHubOrigin);
        response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
        response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      }
      if (request.method === 'OPTIONS') {
        response.writeHead(204);
        return response.end();
      }
    }

    if (request.method === 'GET' && files.has(path)) {
      const [filename, mime] = files.get(path);
      response.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
      return response.end(readFileSync(new URL(filename, import.meta.url)));
    }
    if (request.method === 'GET' && path === '/api/health') {
      return json(response, 200, { ok: true });
    }
    if (request.method === 'POST' && path === '/api/rooms') {
      const body = await bodyOf(request);
      checkHost(body.host);
      const room = newRoom(body.count);
      saveRoom.run(room.id, JSON.stringify(room));
      return json(response, 201, { id: room.id, token: room.token });
    }
    const match = /^\/api\/rooms\/([a-f0-9-]{36})(?:\/(phase|song|vote|generate))?$/.exec(path);
    if (!match) fail('Diese Seite wurde nicht gefunden.', 404);
    const [, id, action] = match;
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1] || '';
    if (request.method === 'GET' && !action) {
      const record = getRoom.get(id);
      if (!record) fail('Diese Spielrunde wurde nicht gefunden.', 404);
      return json(response, 200, viewRoom(JSON.parse(record.state), token, Boolean(apiKey)));
    }
    if (request.method !== 'POST' || !action) fail('Diese Aktion ist nicht verfügbar.', 405);
    const body = await bodyOf(request);
    if (action === 'generate') return json(response, 200, await generate(id, token, body));
    withRoom(id, (room) => changeRoom(room, token, action, body));
    return json(response, 200, { ok: true });
  } catch (error) {
    if (response.headersSent || response.destroyed) return response.end();
    if (!error.status) console.error(error);
    return json(response, error.status || 500, { error: error.status ? error.message : 'Der Spielserver meldet einen Fehler.' });
  }
});

server.listen(port, process.env.HOST || '0.0.0.0', () => {
  const activePort = server.address().port;
  console.log('Songduell: http://localhost:' + activePort + '/');
  if (!configuredHostCode) console.log('Moderationscode für diese Serverlaufzeit: ' + hostCode);
  for (const address of Object.values(networkInterfaces()).flat()) {
    if (address?.family === 'IPv4' && !address.internal) {
      console.log('Im selben WLAN: http://' + address.address + ':' + activePort + '/');
    }
  }
});

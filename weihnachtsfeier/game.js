export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function readText(body, key, max, required = true) {
  const value = typeof body[key] === 'string' ? body[key].trim() : '';
  if ((required && !value) || value.length > max) fail('Bitte prüft die Eingaben.');
  return value;
}

export function makePrompt(idea, genre) {
  return [
    'Schreibe einen originellen, gut singbaren deutschen Songtext für die Weihnachtsfeier eines Schulkollegiums.',
    'Verwende zwei kurze Strophen und einen eingängigen Refrain. Markiere die Abschnitte mit [Verse] und [Chorus].',
    'Der Ton soll humorvoll und wertschätzend sein. Gib nur den direkt verwendbaren Songtext aus.',
    '',
    'Genre: ' + genre,
    'Idee des Teams: ' + idea,
  ].join('\n');
}

export function newRoom(count) {
  if (!Number.isInteger(count) || count < 6 || count > 10) fail('Wähle 6 bis 10 Gruppen.');
  return {
    id: crypto.randomUUID(),
    token: crypto.randomUUID(),
    phase: 'write',
    teams: Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      token: crypto.randomUUID(),
      song: null,
      vote: null,
      generations: 0,
    })),
  };
}

function actor(room, token) {
  const host = token === room.token;
  const team = room.teams.find((entry) => entry.token === token);
  if (token && !host && !team) fail('Dieser Zugangslink ist ungültig.', 403);
  return { host, team };
}

export function viewRoom(room, token, ai) {
  const { host, team } = actor(room, token);
  const songs = room.teams.flatMap((entry) => {
    if (!entry.song || (room.phase === 'write' && !host && entry !== team)) return [];
    const song = { id: entry.id, ...entry.song };
    if (room.phase === 'results') {
      song.votes = room.teams.filter((voter) => voter.vote === entry.id).length;
    }
    return [song];
  });
  if (room.phase === 'results') songs.sort((a, b) => b.votes - a.votes || a.id - b.id);
  return {
    id: room.id, phase: room.phase, host, ai, songs,
    count: room.teams.length,
    submitted: room.teams.filter((entry) => entry.song).length,
    voted: room.teams.filter((entry) => entry.vote).length,
    team: team ? { id: team.id, song: team.song, vote: team.vote } : null,
    invites: host ? room.teams.map((entry) => ({ id: entry.id, token: entry.token })) : [],
  };
}

export function changeRoom(room, token, action, body) {
  const { host, team } = actor(room, token);
  if (action === 'phase' && host) {
    if (room.phase === 'write' && room.teams.filter((entry) => entry.song).length >= 2) {
      room.phase = 'vote';
    } else if (room.phase === 'vote' && room.teams.some((entry) => entry.vote)) {
      room.phase = 'results';
    } else {
      fail('Es braucht mindestens zwei Songs für die Abstimmung und eine Stimme für die Auswertung.', 409);
    }
    return;
  }
  if (!team) fail('Öffnet euren Gruppenlink für diese Aktion.', 403);

  if (action === 'song' && room.phase === 'write') {
    const url = readText(body, 'url', 300);
    if (!/^https:\/\/(?:www\.)?suno\.com\/(?:s|song)\/[a-z\d_-]+\/?(?:\?[^#\s]*)?$/i.test(url)) {
      fail('Bitte einen Freigabelink von suno.com eintragen.');
    }
    team.song = {
      name: readText(body, 'name', 60),
      genre: readText(body, 'genre', 120),
      title: readText(body, 'title', 120),
      url,
    };
    return;
  }
  if (action === 'vote' && room.phase === 'vote') {
    if (team.vote) fail('Eure Gruppe hat schon abgestimmt.', 409);
    if (body.id === team.id || !room.teams.some((entry) => entry.id === body.id && entry.song)) {
      fail('Wählt einen eingereichten Song einer anderen Gruppe.');
    }
    team.vote = body.id;
    return;
  }
  if (action === 'generate' && room.phase === 'write') {
    const prompt = makePrompt(readText(body, 'idea', 1600), readText(body, 'genre', 120));
    if (team.generations >= 5) fail('Pro Gruppe sind fünf KI-Entwürfe möglich.', 429);
    team.generations++;
    return prompt;
  }
  fail('Diese Aktion ist in der aktuellen Spielphase gesperrt.', 409);
}

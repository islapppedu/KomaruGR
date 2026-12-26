const CACHE_TTL = 5 * 60 * 1000;
const MAX_ARCHIVES = 3;
const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 50;
const cache = new Map();

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function apiError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function chessComError(status) {
  if (status === 404) return apiError(404, 'Chess.com user not found.');
  if (status === 410) return apiError(410, 'This Chess.com account is closed or unavailable.');
  if (status === 429) return apiError(429, 'Rate limited by Chess.com. Wait a moment and try again.');
  return apiError(502, `Chess.com API request failed (${status}).`);
}

function parseLimit(value) {
  if (value == null || value === '') return DEFAULT_LIMIT;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

function mapGame(game) {
  return {
    url: game.url,
    end_time: game.end_time,
    time_class: game.time_class,
    time_control: game.time_control,
    rated: game.rated,
    pgn: game.pgn,
    white: {
      username: game.white.username,
      rating: game.white.rating,
      result: game.white.result
    },
    black: {
      username: game.black.username,
      rating: game.black.rating,
      result: game.black.result
    }
  };
}

async function fetchChessCom(url) {
  const username = process.env.CHESSCOM_USERNAME || 'YOUR_CHESSCOM_USERNAME';
  const email = process.env.CHESSCOM_EMAIL || 'YOUR_EMAIL@example.com';
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': `my-chess-analyzer/1.0 (username: ${username}; contact: ${email})`
    }
  });
  if (!response.ok) throw chessComError(response.status);
  return response.json();
}

async function getGames(username, limit) {
  const cached = cache.get(username);
  if (cached && cached.expiresAt > Date.now()
    && (cached.games.length >= limit || cached.requestedLimit >= limit || cached.complete)) {
    return cached.games.slice(0, limit);
  }

  const profileUrl = `https://api.chess.com/pub/player/${username}/games/archives`;
  const profile = await fetchChessCom(profileUrl);
  const archives = Array.isArray(profile.archives) ? profile.archives : [];
  const games = [];
  let requests = 0;
  let index = archives.length - 1;

  for (;
    index >= 0 && requests < MAX_ARCHIVES && games.length < limit;
    index--, requests++) {
    const archiveUrl = new URL(archives[index]);
    if (archiveUrl.protocol !== 'https:'
      || archiveUrl.hostname !== 'api.chess.com'
      || !archiveUrl.pathname.startsWith(`/pub/player/${username}/games/`)) {
      throw apiError(502, 'Chess.com returned an invalid archive URL.');
    }
    const archive = await fetchChessCom(archiveUrl.href);
    if (Array.isArray(archive.games)) {
      games.push(...archive.games.filter(game =>
        game.rules === 'chess' && typeof game.pgn === 'string' && game.pgn.trim()
      ));
    }
  }

  games.sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
  const mapped = games.slice(0, MAX_LIMIT).map(mapGame);
  cache.set(username, {
    expiresAt: Date.now() + CACHE_TTL,
    games: mapped,
    requestedLimit: limit,
    complete: index < 0
  });
  return mapped.slice(0, limit);
}

module.exports = async function chessComGames(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return json(res, 405, { error: 'Method not allowed.' });
  }

  const query = req.query || Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
  const rawUsername = typeof query.username === 'string' ? query.username : '';
  const username = rawUsername.trim().toLowerCase();
  if (!/^[a-z0-9_-]+$/.test(username)) {
    return json(res, 400, { error: 'Enter a username using only letters, numbers, hyphens, or underscores.' });
  }

  const limit = parseLimit(query.limit);
  try {
    const games = await getGames(username, limit);
    if (!games.length) {
      return json(res, 200, {
        username,
        games,
        message: 'No recent standard chess games found (note: Chess.com caches public API data for up to 12 hours).'
      });
    }
    return json(res, 200, { username, games });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 502;
    return json(res, status, { error: error.message || 'Unable to load Chess.com games.' });
  }
};

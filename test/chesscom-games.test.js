const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/chesscom-games');

async function invoke(query, method = 'GET') {
  let body;
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { body = value; }
  };
  await handler({ method, query }, res);
  return { status: res.statusCode, body: JSON.parse(body), headers: res.headers };
}

test('validates usernames and HTTP method before making upstream requests', async () => {
  const upstream = mock.method(global, 'fetch', async () => {
    throw new Error('unexpected upstream request');
  });
  try {
    assert.equal((await invoke({ username: ' bad/name ' })).status, 400);
    assert.equal((await invoke({ username: 'valid' }, 'POST')).status, 405);
    assert.equal(upstream.mock.callCount(), 0);
  } finally {
    upstream.mock.restore();
  }
});

test('fetches newest monthly archives sequentially, filters and maps games, and caches results', async () => {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const upstream = mock.method(global, 'fetch', async (url, options) => {
    calls.push({ url, options });
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    if (url.endsWith('/games/archives')) {
      return Response.json({ archives: [
        'https://api.chess.com/pub/player/caseuser/games/2026/1',
        'https://api.chess.com/pub/player/caseuser/games/2026/2',
        'https://api.chess.com/pub/player/caseuser/games/2026/3'
      ] });
    }
    if (url.endsWith('/2026/3')) {
      return Response.json({ games: [
        { rules: 'chess', pgn: 'new', end_time: 20, url: 'new', time_class: 'blitz', time_control: '300', rated: true, white: { username: 'caseuser', rating: 1200, result: 'win' }, black: { username: 'rival', rating: 1300, result: 'checkmated' } },
        { rules: 'chess960', pgn: 'variant', end_time: 99 },
        { rules: 'chess', pgn: '  ', end_time: 98 }
      ] });
    }
    if (url.endsWith('/2026/2')) {
      return Response.json({ games: [
        { rules: 'chess', pgn: 'old', end_time: 10, url: 'old', time_class: 'rapid', time_control: '600', rated: false, white: { username: 'rival', rating: 1100, result: 'win' }, black: { username: 'caseuser', rating: 1000, result: 'checkmated' } }
      ] });
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  try {
    const result = await invoke({ username: ' CASEUSER ', limit: '2' });
    assert.equal(result.status, 200);
    assert.equal(result.body.username, 'caseuser');
    assert.deepEqual(result.body.games.map(game => game.url), ['new', 'old']);
    assert.deepEqual(Object.keys(result.body.games[0]), [
      'url', 'end_time', 'time_class', 'time_control', 'rated', 'pgn', 'white', 'black'
    ]);
    assert.equal(maxActive, 1);
    assert.deepEqual(calls.slice(0, 3).map(call => call.url), [
      'https://api.chess.com/pub/player/caseuser/games/archives',
      'https://api.chess.com/pub/player/caseuser/games/2026/3',
      'https://api.chess.com/pub/player/caseuser/games/2026/2'
    ]);
    assert.match(calls[0].options.headers['User-Agent'], /my-chess-analyzer\/1\.0 \(username: .*; contact: .*\)/);
    const callCount = calls.length;
    await invoke({ username: 'caseuser', limit: '2' });
    assert.equal(calls.length, callCount);
  } finally {
    upstream.mock.restore();
  }
});

test('caps archive requests and returns the empty-result message', async () => {
  const calls = [];
  const upstream = mock.method(global, 'fetch', async url => {
    calls.push(url);
    if (url.endsWith('/games/archives')) {
      return Response.json({ archives: [1, 2, 3, 4].map(month =>
        `https://api.chess.com/pub/player/emptyuser/games/2026/${month}`) });
    }
    return Response.json({ games: [{ rules: 'chess960', pgn: 'variant' }] });
  });
  try {
    const result = await invoke({ username: 'emptyuser' });
    assert.equal(calls.length, 4);
    assert.equal(result.body.games.length, 0);
    assert.match(result.body.message, /No recent standard chess games found/);
  } finally {
    upstream.mock.restore();
  }
});

test('maps Chess.com account and rate-limit errors to clear responses', async () => {
  for (const [username, status, message] of [
    ['missinguser', 404, 'Chess.com user not found.'],
    ['closeduser', 410, 'This Chess.com account is closed or unavailable.'],
    ['limiteduser', 429, 'Rate limited by Chess.com. Wait a moment and try again.']
  ]) {
    const upstream = mock.method(global, 'fetch', async () => new Response('', { status }));
    try {
      const result = await invoke({ username });
      assert.equal(result.status, status);
      assert.equal(result.body.error, message);
    } finally {
      upstream.mock.restore();
    }
  }
});

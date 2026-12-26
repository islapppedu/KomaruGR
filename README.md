# ChessLens

Static GitHub Pages hosting serves the analyzer; its `/api` directory is a Vercel-compatible Node.js proxy and is not executed by GitHub Pages. Deploy the repository to Vercel for the proxy route, and set `CHESSCOM_USERNAME` and `CHESSCOM_EMAIL` to identify the Chess.com API client. The browser tries the same-origin proxy first, then falls back to Chess.com's public API when that route is unavailable.

The proxy endpoint is `GET /api/chesscom-games?username=<name>&limit=15`.

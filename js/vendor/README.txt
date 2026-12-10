Folder for the browser SQLite engine (sql.js 1.10.3), so the app works without the Internet.

server.py downloads these files automatically the first time it starts.
To download them by hand, save these here:

  https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/sql-wasm.js
  https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/sql-wasm.wasm
  https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/sql-asm.js

Without these files the app loads sql.js from the CDN (needs the Internet).

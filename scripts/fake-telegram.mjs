#!/usr/bin/env node
// Local stand-in for the Telegram Bot API, for testing device notifications without
// contacting Telegram. It listens on 127.0.0.1 only, accepts
// POST /bot<token>/sendMessage, prints the message text and answers like Telegram
// ({"ok":true,...}). The bot token and chat id are never printed or stored.
//
//   node scripts/fake-telegram.mjs                      # port 8081
//   node scripts/fake-telegram.mjs --port 8090 --out messages.jsonl
//
// Point a LOCAL app at it with TELEGRAM_API_BASE=http://127.0.0.1:<port>. The app
// ignores TELEGRAM_API_BASE on Vercel Production (src/lib/telegram.ts).
//
// Options:
//   --port <n>     port on 127.0.0.1 (default 8081)
//   --out <file>   also append {"text": ...} per message as one JSON line (for scripted checks)
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 64 * 1024;

function parseArgs(argv) {
  const options = { port: 8081, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port") options.port = Number(argv[++i]);
    else if (arg === "--out") options.out = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error("--port must be 1-65535");
  return options;
}

const options = parseArgs(process.argv.slice(2));
let messageId = 0;

function reply(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

const server = createServer((request, response) => {
  // /bot<token>/sendMessage; the token is matched but never logged.
  const path = (request.url || "").split("?")[0];
  if (request.method === "GET" && path === "/") return reply(response, 200, { ok: true, fake: true });
  if (request.method !== "POST" || !/^\/bot[^/]+\/sendMessage$/.test(path)) {
    return reply(response, 404, { ok: false, error_code: 404, description: "Not Found (fake Telegram accepts POST /bot<token>/sendMessage only)" });
  }

  const chunks = [];
  let size = 0;
  request.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      reply(response, 413, { ok: false, error_code: 413, description: "Request Entity Too Large" });
      request.destroy();
    } else chunks.push(chunk);
  });
  request.on("end", () => {
    if (response.headersSent) return;
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(response, 400, { ok: false, error_code: 400, description: "Bad Request: invalid JSON" });
    }
    if (typeof payload?.text !== "string" || !payload.text || payload.chat_id === undefined) {
      return reply(response, 400, { ok: false, error_code: 400, description: "Bad Request: chat_id and text are required" });
    }
    messageId += 1;
    console.log(`----- message ${messageId} -----\n${payload.text}\n`);
    if (options.out) appendFileSync(options.out, `${JSON.stringify({ text: payload.text })}\n`);
    reply(response, 200, { ok: true, result: { message_id: messageId, date: Math.floor(Date.now() / 1000) } });
  });
});

server.listen(options.port, HOST, () => {
  console.log(`Fake Telegram listening on http://${HOST}:${options.port} (no real Telegram is contacted)`);
});

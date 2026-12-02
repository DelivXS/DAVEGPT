"use strict";
require("dotenv").config();

const fs = require("fs");
const http = require("http");
const config = require("./config");

fs.mkdirSync(config.sessionsDirectory, { recursive: true });
fs.mkdirSync(config.dataDirectory, { recursive: true });

const sessions = require("./lib/sessionManager");
const { startTelegram } = require("./lib/telegramBot");

process.on("unhandledRejection", (error) => console.error("[unhandledRejection]", error));
process.on("uncaughtException", (error) => console.error("[uncaughtException]", error));

(async () => {
  console.log(`${config.botName} starting...`);

  if (!config.openrouterKey) console.warn("OPENROUTER_API_KEY is not set: the AI cannot reply until you add it.");

  const restored = await sessions.restoreAll();
  console.log(`Restored sessions: ${restored.length ? restored.join(", ") : "none"}`);

  const bot = startTelegram();

  // Tiny health endpoint so hosts like Railway / Render / Back4app keep the app alive
  http
    .createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${config.botName} is running\n`);
    })
    .listen(config.port, "0.0.0.0");

  const stop = () => {
    try {
      bot?.stop("shutdown");
    } catch {}
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
})();

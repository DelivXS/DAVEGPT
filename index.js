"use strict";
require("dotenv").config();

const fs = require("fs");
const crypto = require("crypto");
const config = require("./config");

fs.mkdirSync(config.sessionsDirectory, { recursive: true });
fs.mkdirSync(config.dataDirectory, { recursive: true });

if (!config.adminToken) {
  // No ADMIN_TOKEN set: generate one for this run instead of leaving the
  // pairing dashboard open to anyone who finds the URL. Set ADMIN_TOKEN
  // yourself so it stays the same across redeploys.
  config.adminToken = crypto.randomBytes(18).toString("hex");
  console.warn(
    `ADMIN_TOKEN is not set. Generated a temporary one for this run:\n  ${config.adminToken}\n` +
      "Set ADMIN_TOKEN in your .env so it doesn't change on every restart."
  );
}

const sessions = require("./lib/sessionManager");
const { startWebServer } = require("./lib/webServer");

process.on("unhandledRejection", (error) => console.error("[unhandledRejection]", error));
process.on("uncaughtException", (error) => console.error("[uncaughtException]", error));

(async () => {
  console.log(`${config.botName} starting...`);

  if (!config.openrouterKey) console.warn("OPENROUTER_API_KEY is not set: the AI cannot reply until you add it.");

  const restored = await sessions.restoreAll();
  console.log(`Restored sessions: ${restored.length ? restored.join(", ") : "none"}`);

  const server = startWebServer();

  const stop = () => {
    try {
      server?.close();
    } catch {}
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
})();

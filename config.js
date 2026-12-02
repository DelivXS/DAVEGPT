"use strict";
const path = require("path");
const ROOT = path.resolve(__dirname);

module.exports = {
  botName: "DAVE ASSISTANT",
  rootDir: ROOT,
  sessionsDirectory: process.env.SESSIONS_DIR || path.join(ROOT, "sessions"),
  dataDirectory: process.env.DATA_DIR || path.join(ROOT, "data"),

  openrouterKey: process.env.OPENROUTER_API_KEY || "",
  openrouterModel: process.env.OPENROUTER_MODEL || "", // empty = auto-pick a free model
  maxTokens: 400,
  temperature: 0.8,

  // Replies to messages older than this (seconds) are skipped, so a reconnect never triggers a flood
  maxMessageAgeSeconds: 120,

  // New chat gets the welcome message, and again after this many hours of silence
  welcomeAgainAfterHours: 24,

  // How many past messages per chat the AI remembers (saved to disk)
  historyLimit: 40,

  // Min seconds between replies in the same chat
  cooldownSeconds: 1,

  groupsEnabled: true,

  reconnectBaseDelayMs: 3000,
  reconnectMaxDelayMs: 60000,
  restoreConcurrency: 3,
  pairingTimeoutMs: 90000,
  pairingWaitMs: 2500,

  port: Number(process.env.PORT || 3000),
};

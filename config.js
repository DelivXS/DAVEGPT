"use strict";
const path = require("path");
const ROOT = path.resolve(__dirname);

const num = (name, fallback) => {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

module.exports = {
  botName: "DAVE ASSISTANT",
  rootDir: ROOT,
  sessionsDirectory: process.env.SESSIONS_DIR || path.join(ROOT, "sessions"),
  dataDirectory: process.env.DATA_DIR || path.join(ROOT, "data"),
  timezone: process.env.TZ || "Africa/Lagos",

  // Required to use the pairing dashboard's API (Authorization: Bearer <token>).
  // If left empty, index.js generates a one-off token at startup and logs it.
  adminToken: process.env.ADMIN_TOKEN || "",

  openrouterKey: process.env.OPENROUTER_API_KEY || "",
  openrouterModel: process.env.OPENROUTER_MODEL || "", // empty = auto-pick a free model
  maxTokens: 400,
  temperature: 0.85,

  // Replies to messages older than this (seconds) are skipped, so a reconnect never triggers a flood
  maxMessageAgeSeconds: 120,

  // New chat gets a personal first message, and again after this many hours of silence
  welcomeAgainAfterHours: 24,

  // How many past messages per private chat the AI remembers (saved to disk)
  historyLimit: 40,

  // Min seconds between replies in the same private chat
  cooldownSeconds: 1,

  // If you text a chat yourself, the bot stays quiet there for this long
  humanTakeoverSeconds: num("HUMAN_TAKEOVER_SECONDS", 480),

  // ---- Groups (each group is switched on/off with .gc on / .gc off, default OFF) ----
  groupsEnabled: true,
  groupChatChance: num("GROUP_CHAT_CHANCE", 0.25), // chance to jump into a conversation it wasn't tagged in
  groupMinGapSeconds: num("GROUP_MIN_GAP_SECONDS", 60), // min time between its unprompted messages in a group
  groupMaxPerHour: num("GROUP_MAX_PER_HOUR", 15), // cap on unprompted messages per group per hour
  groupLogLimit: 20, // recent group messages it reads for context
  reviveAfterHours: num("REVIVE_AFTER_HOURS", 3), // group silent this long -> it starts a conversation
  reviveCooldownHours: num("REVIVE_COOLDOWN_HOURS", 6),
  reviveCheckMinutes: 10,
  reviveFromHour: num("REVIVE_FROM_HOUR", 8), // only wakes groups between these hours (Lagos time)
  reviveToHour: num("REVIVE_TO_HOUR", 22),

  // ---- Voice notes (private chats) ----
  voiceChance: num("VOICE_CHANCE", 0.15), // chance a short reply is sent as a voice note
  voiceMaxChars: 220,
  voiceLang: process.env.VOICE_LANG || "en",
  voicePitch: num("VOICE_PITCH", 0.82), // below 1 = deeper voice, 1 = untouched

  // Photos sent ONLY when someone asks for one, as view-once, in private chats.
  // Comma-separated direct image links in PHOTO_URLS (kept in env so they never sit in a public repo).
  photoUrls: String(process.env.PHOTO_URLS || "")
    .split(/[\s,]+/)
    .filter((u) => /^https?:\/\//i.test(u)),

  reconnectBaseDelayMs: 3000,
  reconnectMaxDelayMs: 60000,
  restoreConcurrency: 3,
  pairingTimeoutMs: 90000,
  pairingWaitMs: 2500,

  port: Number(process.env.PORT || 3000),
};

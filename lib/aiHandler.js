"use strict";
/**
 * Dave Assistant: message brain.
 *
 * - The ONLY command is `.ai on` / `.ai off` (sent by you, from the paired WhatsApp number).
 * - AI off  -> the bot stays completely silent.
 * - AI on   -> private chats get a welcome message, then in-character replies with per-chat memory.
 *              In groups it answers only when you are @tagged or someone replies to the bot.
 */

const { normalizeMessageContent, jidNormalizedUser } = require("@whiskeysockets/baileys");
const config = require("../config");
const store = require("./store");
const { chat } = require("./openrouter");
const { systemPrompt, welcomeMessage } = require("../persona");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** sessionId -> runtime data */
const runtime = new Map();

function rt(sessionId) {
  if (!runtime.has(sessionId)) {
    runtime.set(sessionId, {
      // AI starts ON after pairing so it works straight away; .ai off silences it
      state: { ai: true, greeted: {}, ...store.load(sessionId, "state", {}) },
      history: new Map(Object.entries(store.load(sessionId, "history", {}))),
      lastReply: new Map(),
      sentIds: new Set(),
      queues: new Map(),
    });
  }
  return runtime.get(sessionId);
}

function forget(sessionId) {
  runtime.delete(sessionId);
  store.wipe(sessionId);
}

function isAiOn(sessionId) {
  return rt(sessionId).state.ai;
}

function getText(msg) {
  const content = normalizeMessageContent(msg.message);
  if (!content) return "";
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    ""
  );
}

function timestampSeconds(msg) {
  const t = msg.messageTimestamp;
  if (t == null) return 0;
  if (typeof t === "object") return typeof t.toNumber === "function" ? t.toNumber() : Number(t.low) || 0;
  return Number(t) || 0;
}

async function sendText(sock, r, jid, text, quoted) {
  await sock.presenceSubscribe(jid).catch(() => {});
  await sock.sendPresenceUpdate("composing", jid).catch(() => {});
  await sleep(Math.min(4000, 600 + text.length * 25)); // human-like typing delay
  const sent = await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
  if (sent?.key?.id) {
    r.sentIds.add(sent.key.id);
    if (r.sentIds.size > 1000) r.sentIds.delete(r.sentIds.values().next().value); // keep memory bounded
  }
  await sock.sendPresenceUpdate("paused", jid).catch(() => {});
}

async function ask(sessionId, r, jid, userText, isGroup, senderName, first = false) {
  const past = r.history.get(jid) || [];
  const content = isGroup ? `${senderName || "Someone"}: ${userText}` : userText;
  let context = isGroup
    ? "\n\nContext: you are in a WhatsApp GROUP and were tagged."
    : "\n\nContext: this is a private chat.";
  if (first && !isGroup) {
    context +=
      `\nThis is the first message from this person in a while. Greet them warmly in one short, fresh line` +
      (senderName ? ` (their WhatsApp name is "${senderName}", use their first name naturally)` : "") +
      ", then respond to what they actually said. Make it feel personal to them.";
  }

  const reply = await chat(systemPrompt + context, [...past, { role: "user", content }]);

  const next = [...past, { role: "user", content }, { role: "assistant", content: reply }];
  while (next.length > config.historyLimit) next.shift();
  while (next.length && next[0].role !== "user") next.shift();
  r.history.set(jid, next);
  store.save(sessionId, "history", Object.fromEntries(r.history));
  return reply;
}

async function respond(sock, sessionId, r, msg, jid, text, isGroup) {
  // Respect the per-chat cooldown by waiting instead of dropping the message
  const wait = (r.lastReply.get(jid) || 0) + config.cooldownSeconds * 1000 - Date.now();
  if (wait > 0) await sleep(wait);

  if (isGroup) {
    const clean = text.replace(/@\d+/g, "").trim() || "hey";
    const reply = await ask(sessionId, r, jid, clean, true, msg.pushName);
    r.lastReply.set(jid, Date.now());
    await sendText(sock, r, jid, reply, msg);
    return;
  }

  // Private chat: the first message (new chat or after a long silence) gets a personal greeting
  // written by the AI for that specific person, together with the answer, in ONE message.
  const hoursSince = (Date.now() - (r.state.greeted[jid] || 0)) / 36e5;
  const first = hoursSince >= config.welcomeAgainAfterHours;
  if (first) {
    r.state.greeted[jid] = Date.now();
    store.save(sessionId, "state", r.state);
  }

  let reply;
  try {
    reply = await ask(sessionId, r, jid, text, false, msg.pushName, first);
  } catch (error) {
    if (!first) throw error;
    console.error(`[${sessionId}] AI unavailable, sending fallback greeting:`, error.message);
    reply = welcomeMessage; // never leave a new person on read
  }
  r.lastReply.set(jid, Date.now());
  await sendText(sock, r, jid, reply);
}

async function handle(sock, msg, { sessionId }) {
  if (!msg?.message) return;
  const r = rt(sessionId);

  const jid = msg.key.remoteJid;
  if (!jid || jid === "status@broadcast" || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) return;
  if (r.sentIds.has(msg.key.id)) return;

  const text = getText(msg).trim();

  /* ---------- the one command: .ai on / .ai off (from your own number) ---------- */
  if (msg.key.fromMe) {
    const match = text.match(/^\.ai(?:\s+(on|off))?$/i);
    if (!match) return;
    const arg = (match[1] || "").toLowerCase();
    if (arg) {
      r.state.ai = arg === "on";
      store.save(sessionId, "state", r.state);
    }
    const out = arg
      ? `Dave Assistant: AI mode ${r.state.ai ? "ON ✅" : "OFF 🛑"}`
      : `Dave Assistant: AI mode is ${r.state.ai ? "ON" : "OFF"}. Use .ai on or .ai off`;
    // Always confirm in your own chat so nobody else sees it
    const self = jidNormalizedUser(sock.user?.id || jid);
    const sent = await sock.sendMessage(self, { text: out }).catch(() => null);
    if (sent?.key?.id) r.sentIds.add(sent.key.id);
    return;
  }

  /* ---------- normal incoming messages ---------- */
  if (!r.state.ai || !text) return;

  const age = Date.now() / 1000 - timestampSeconds(msg);
  if (timestampSeconds(msg) && age > config.maxMessageAgeSeconds) return; // old backlog, ignore

  const isGroup = jid.endsWith("@g.us");

  if (isGroup) {
    if (!config.groupsEnabled) return;
    const ctx = normalizeMessageContent(msg.message)?.extendedTextMessage?.contextInfo;
    const mine = [sock.user?.id, sock.user?.lid].filter(Boolean).map(jidNormalizedUser);
    const mentioned = (ctx?.mentionedJid || []).map(jidNormalizedUser).some((j) => mine.includes(j));
    const repliedToMe =
      ctx?.participant && mine.includes(jidNormalizedUser(ctx.participant)) && r.sentIds.has(ctx.stanzaId);
    if (!mentioned && !repliedToMe) return;
  }

  // One reply at a time per chat, in order
  const previous = r.queues.get(jid) || Promise.resolve();
  const next = previous
    .then(() => respond(sock, sessionId, r, msg, jid, text, isGroup))
    .catch((error) => console.error(`[${sessionId}] reply failed:`, error.message));
  r.queues.set(jid, next);
}

module.exports = { handle, forget, isAiOn };

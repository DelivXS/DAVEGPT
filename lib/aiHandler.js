"use strict";
/**
 * Dave Assistant: message brain.
 *
 * Commands (only from your own number):
 *   .ai on|off     everything on/off
 *   .gc on|off     THIS group on/off (each group is separate, default OFF)
 *   .voice on|off  voice notes on/off
 *
 * Private chats: replies to every message in Dave's voice, with per-chat memory.
 * Groups (when switched on): replies when tagged, joins conversations by tagging people,
 *   and wakes the group up when it goes quiet.
 */

const { normalizeMessageContent, jidNormalizedUser } = require("@whiskeysockets/baileys");
const config = require("../config");
const store = require("./store");
const voice = require("./voice");
const { chat } = require("./openrouter");
const { systemPrompt, groupAddendum, welcomeMessage } = require("../persona");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** sessionId -> runtime data */
const runtime = new Map();

function rt(sessionId) {
  if (!runtime.has(sessionId)) {
    runtime.set(sessionId, {
      // AI starts ON after pairing so it works straight away; groups start OFF until .gc on
      state: { ai: true, voice: true, greeted: {}, minor: {}, photos: {}, groups: {}, ...store.load(sessionId, "state", {}) },
      history: new Map(Object.entries(store.load(sessionId, "history", {}))),
      lastReply: new Map(),
      sentIds: new Set(),
      queues: new Map(),
      ownerActive: new Map(), // jid -> last time YOU typed there (bot stays quiet after)
      groupLog: new Map(), // jid -> [{who, text}]
      groupMeta: new Map(), // jid -> {lastMsgAt, lastBotAt, botTimes, lastRevive, speakers}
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

function markSent(r, sent) {
  if (!sent?.key?.id) return;
  r.sentIds.add(sent.key.id);
  if (r.sentIds.size > 1000) r.sentIds.delete(r.sentIds.values().next().value); // keep memory bounded
}

async function sendText(sock, r, jid, text, { quoted, mentions } = {}) {
  await sock.presenceSubscribe(jid).catch(() => {});
  await sock.sendPresenceUpdate("composing", jid).catch(() => {});
  await sleep(Math.min(4000, 600 + text.length * 25)); // human-like typing delay
  const sent = await sock.sendMessage(
    jid,
    { text, ...(mentions?.length ? { mentions } : {}) },
    quoted ? { quoted } : undefined
  );
  markSent(r, sent);
  await sock.sendPresenceUpdate("paused", jid).catch(() => {});
}

/* ---------- private chat brain ---------- */

async function ask(sessionId, r, jid, userText, senderName, first = false) {
  const past = r.history.get(jid) || [];
  let context = "\n\nContext: this is a private chat.";
  if (first) {
    context +=
      `\nThis is the first message from this person in a while. Greet them in one short, fresh line that makes clear it's Dave` +
      (senderName ? ` (their WhatsApp name is "${senderName}", use their first name naturally)` : "") +
      ", then respond to what they actually said. Make it feel personal to them.";
  }

  const reply = await chat(systemPrompt + context, [...past, { role: "user", content: userText }]);
  remember(sessionId, r, jid, userText, reply);
  return reply;
}

function remember(sessionId, r, jid, userText, assistantText) {
  const next = [
    ...(r.history.get(jid) || []),
    { role: "user", content: userText },
    { role: "assistant", content: assistantText },
  ];
  while (next.length > config.historyLimit) next.shift();
  while (next.length && next[0].role !== "user") next.shift();
  r.history.set(jid, next);
  store.save(sessionId, "history", Object.fromEntries(r.history));
}

/* ---------- photo requests (view-once, only when asked) ---------- */

const PHOTO_WORDS = "(?:pic|pics|picture|pictures|photo|photos|selfie|selfies|image|images|snap|snaps|face)";
const ASK_PHOTO = [
  new RegExp(
    `\\b(?:send|share|show|drop|post|let me see|lemme see|can i see|could i see|may i see|wan see|want to see|wanna see|abeg send|see)\\b[^.?!]{0,30}\\b${PHOTO_WORDS}\\b`,
    "i"
  ),
  new RegExp(`\\b(?:your|ur|ya)\\s+${PHOTO_WORDS}\\b`, "i"),
  /\b(?:what do you look like|how do you look|how you look|wetin you look like|face reveal|see your face|wanna see you|want to see you)\b/i,
];
const CAPTIONS = ["There you go 😎", "Here you go 🙂", "Just for you 😄", "Take a look 😅"];

function asksForPhoto(text) {
  if (text.length > 140 || /\bmy\s+(?:pic|pics|picture|photo|selfie|image)\b/i.test(text)) return false;
  return ASK_PHOTO.some((re) => re.test(text));
}

// If a chat mentions an age under 18, photos and flirting are off for that chat for good
function mentionsMinorAge(text) {
  const t = text.toLowerCase();
  const unit = "(?!\\s*(?:min|mins|minutes|hour|hours|hr|hrs|sec|seconds|day|days|km|miles|mile|k\\b|%|naira))";
  return (
    new RegExp(`\\b(?:i'?m|i am|im|am)\\s*(?:only\\s*)?(?:1[0-7]|[89])\\b${unit}`).test(t) ||
    /\b(?:1[0-7]|[89])\s*(?:yrs?|years?|y\/o|yo)\b/.test(t) ||
    /\bi'?m\s+(?:still\s+)?in\s+(?:jss|ss)\s*[1-3]\b/.test(t)
  );
}

async function trySendPhoto(sock, sessionId, r, jid, userText) {
  const urls = config.photoUrls;
  const sent = r.state.photos[jid] || 0;
  if (!urls.length || sent >= urls.length || r.state.minor[jid]) return false;
  try {
    await sock.sendPresenceUpdate("composing", jid).catch(() => {});
    await sleep(1500);
    const caption = CAPTIONS[Math.floor(Math.random() * CAPTIONS.length)];
    const message = await sock.sendMessage(jid, { image: { url: urls[sent] }, caption, viewOnce: true });
    markSent(r, message);
    r.state.photos[jid] = sent + 1;
    store.save(sessionId, "state", r.state);
    remember(sessionId, r, jid, userText, `${caption} (I sent a view-once photo of me)`);
    return true;
  } catch (error) {
    console.error(`[${sessionId}] photo send failed:`, error.message);
    return false; // fall back to a normal AI reply
  } finally {
    await sock.sendPresenceUpdate("paused", jid).catch(() => {});
  }
}

/* ---------- voice notes ---------- */

const ASK_VOICE = /\b(?:voice\s?-?notes?|voicenotes?|vn|send (?:me )?(?:a )?(?:voice|audio)|talk to me|speak to me|say it|record (?:it|yourself|a))\b/i;

async function trySendVoice(sock, sessionId, r, jid, text) {
  if (!voice.available()) return false;
  const spoken = voice.clean(text);
  if (spoken.length < 2 || spoken.length > config.voiceMaxChars) return false;
  try {
    await sock.presenceSubscribe(jid).catch(() => {});
    await sock.sendPresenceUpdate("recording", jid).catch(() => {});
    const audio = await voice.speak(spoken);
    await sleep(Math.min(3000, 800 + spoken.length * 15));
    const sent = await sock.sendMessage(jid, { audio, mimetype: "audio/ogg; codecs=opus", ptt: true });
    markSent(r, sent);
    return true;
  } catch (error) {
    console.error(`[${sessionId}] voice note failed, sending text instead:`, error.message);
    return false;
  } finally {
    await sock.sendPresenceUpdate("paused", jid).catch(() => {});
  }
}

/* ---------- private chat flow ---------- */

async function respondPrivate(sock, sessionId, r, msg, jid, text) {
  const wait = (r.lastReply.get(jid) || 0) + config.cooldownSeconds * 1000 - Date.now();
  if (wait > 0) await sleep(wait);

  // Age safety: remember per chat if someone says they're under 18
  if (mentionsMinorAge(text) && !r.state.minor[jid]) {
    r.state.minor[jid] = true;
    store.save(sessionId, "state", r.state);
  }

  // Photo request: view-once, private chats only, only when asked
  if (asksForPhoto(text) && (await trySendPhoto(sock, sessionId, r, jid, text))) {
    r.lastReply.set(jid, Date.now());
    return;
  }

  // The first message (new chat or after a long silence) gets a personal greeting
  const hoursSince = (Date.now() - (r.state.greeted[jid] || 0)) / 36e5;
  const first = hoursSince >= config.welcomeAgainAfterHours;
  if (first) {
    r.state.greeted[jid] = Date.now();
    store.save(sessionId, "state", r.state);
  }

  let reply;
  try {
    reply = await ask(sessionId, r, jid, text, msg.pushName, first);
  } catch (error) {
    if (!first) throw error;
    console.error(`[${sessionId}] AI unavailable, sending fallback greeting:`, error.message);
    reply = welcomeMessage; // never leave a new person on read
  }
  r.lastReply.set(jid, Date.now());

  // Voice note when asked for, or now and then on short replies
  const wantsVoice = ASK_VOICE.test(text);
  const randomVoice = !first && Math.random() < config.voiceChance;
  if (r.state.voice && (wantsVoice || randomVoice) && (await trySendVoice(sock, sessionId, r, jid, reply))) return;

  await sendText(sock, r, jid, reply);
}

/* ---------- groups ---------- */

function gmeta(r, jid) {
  if (!r.groupMeta.has(jid)) {
    r.groupMeta.set(jid, { lastMsgAt: 0, lastBotAt: 0, botTimes: [], lastRevive: 0, speakers: new Map() });
  }
  return r.groupMeta.get(jid);
}

function logGroup(r, jid, who, text) {
  const log = r.groupLog.get(jid) || [];
  log.push({ who, text: String(text).slice(0, 300) });
  while (log.length > config.groupLogLimit) log.shift();
  r.groupLog.set(jid, log);
}

const transcript = (r, jid) => (r.groupLog.get(jid) || []).map((m) => `${m.who}: ${m.text}`).join("\n");

// The person to tag: prefer the phone-number JID when WhatsApp provides one
function senderOf(msg) {
  return msg.key.participantAlt || msg.key.participantPn || msg.key.participant || "";
}
const numberOf = (jid) => String(jid).split("@")[0].split(":")[0];
const isSkip = (text) => /^\W*skip\W*$/i.test(text.trim());

function shouldJoin(r, jid, text) {
  const meta = gmeta(r, jid);
  const now = Date.now();
  if (/^[.!/#$]/.test(text) || text.length < 4) return false; // another bot's command, or noise
  if (now - (r.ownerActive.get(jid) || 0) < config.humanTakeoverSeconds * 1000) return false; // you're talking there
  if (now - meta.lastBotAt < config.groupMinGapSeconds * 1000) return false;
  meta.botTimes = meta.botTimes.filter((t) => now - t < 36e5);
  if (meta.botTimes.length >= config.groupMaxPerHour) return false;
  return Math.random() < config.groupChatChance;
}

async function respondGroup(sock, sessionId, r, msg, jid, mode) {
  const sender = senderOf(msg);
  const name = msg.pushName || "Someone";
  const prompt =
    `Group chat so far (oldest first):\n${transcript(r, jid)}\n\n` +
    `Write Dave's next message, replying to the last line (from ${name}).`;

  let reply = (await chat(systemPrompt + groupAddendum(mode), [{ role: "user", content: prompt }])).trim();
  if (mode === "join" && isSkip(reply)) return;
  reply = reply.replace(/^@\S+\s*/, "").trim(); // the system adds the tag, drop any the model wrote
  if (!reply) return;

  const meta = gmeta(r, jid);
  meta.lastBotAt = Date.now();
  meta.lastMsgAt = Date.now();
  meta.botTimes.push(Date.now());
  logGroup(r, jid, "Dave", reply);

  // Joining uninvited: tag the person so it reads like Dave is talking to them
  const tag = mode === "join" && sender;
  await sendText(sock, r, jid, tag ? `@${numberOf(sender)} ${reply}` : reply, {
    quoted: msg,
    mentions: tag ? [sender] : [],
  });
}

async function reviveGroup(sock, sessionId, r, jid) {
  const meta = gmeta(r, jid);
  const mine = [sock.user?.id, sock.user?.lid].filter(Boolean).map(jidNormalizedUser);

  // Pick someone who spoke here recently, otherwise any member
  let target = null;
  const speakers = [...meta.speakers.entries()].filter(([id]) => id && !mine.includes(jidNormalizedUser(id)));
  if (speakers.length) {
    const [id, info] = speakers[Math.floor(Math.random() * speakers.length)];
    target = { id, name: info.name };
  } else {
    const info = await sock.groupMetadata(jid).catch(() => null);
    const members = (info?.participants || [])
      .map((p) => p.phoneNumber || p.id)
      .filter((id) => id && !mine.includes(jidNormalizedUser(id)));
    if (members.length) target = { id: members[Math.floor(Math.random() * members.length)], name: "" };
  }
  if (!target) return;

  const recent = transcript(r, jid);
  const prompt =
    (recent ? `Recent group messages:\n${recent}\n\n` : "") +
    `You are about to tag ${target.name || "a member of the group"}. Write the message that wakes the group up.`;
  const reply = (await chat(systemPrompt + groupAddendum("revive"), [{ role: "user", content: prompt }]))
    .replace(/^@\S+\s*/, "")
    .trim();
  if (!reply || isSkip(reply)) return;

  logGroup(r, jid, "Dave", reply);
  meta.lastBotAt = Date.now();
  await sendText(sock, r, jid, `@${numberOf(target.id)} ${reply}`, { mentions: [target.id] });
}

async function reviveCheck(sock, sessionId, r = rt(sessionId)) {
  if (!r.state.ai || !config.groupsEnabled) return;
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: config.timezone, hour: "numeric", hour12: false }).format(new Date())
  );
  if (hour < config.reviveFromHour || hour >= config.reviveToHour) return; // sleeping hours

  const now = Date.now();
  for (const [jid, on] of Object.entries(r.state.groups)) {
    if (!on) continue;
    const meta = gmeta(r, jid);
    if (!meta.lastMsgAt) meta.lastMsgAt = now; // start the silence clock
    if (now - meta.lastMsgAt < config.reviveAfterHours * 36e5) continue;
    if (now - meta.lastRevive < config.reviveCooldownHours * 36e5) continue;
    meta.lastRevive = now;
    meta.lastMsgAt = now; // set first so a failure can't loop
    try {
      await reviveGroup(sock, sessionId, r, jid);
    } catch (error) {
      console.error(`[${sessionId}] could not wake ${jid}:`, error.message);
    }
  }
}

/** Called once per live socket: keeps quiet groups awake. */
function startTimers(sock, sessionId) {
  if (sock.__daveTimer) return;
  const r = rt(sessionId);
  sock.__daveTimer = setInterval(() => {
    reviveCheck(sock, sessionId, r).catch((error) => console.error(`[${sessionId}] revive error:`, error.message));
  }, config.reviveCheckMinutes * 60 * 1000);
  if (typeof sock.__daveTimer.unref === "function") sock.__daveTimer.unref();
  sock.ev.on("connection.update", ({ connection }) => {
    if (connection === "close" && sock.__daveTimer) {
      clearInterval(sock.__daveTimer);
      sock.__daveTimer = null;
    }
  });
}

/* ---------- commands (from your own number only) ---------- */

async function runCommand(sock, sessionId, r, msg, jid, name, arg) {
  const isGroup = jid.endsWith("@g.us");
  let out;

  if (name === "ai") {
    if (arg) r.state.ai = arg === "on";
    out = arg ? `Dave: everything ${r.state.ai ? "ON ✅" : "OFF 🛑"}` : `Dave is ${r.state.ai ? "ON" : "OFF"}. Use .ai on / .ai off`;
  } else if (name === "voice") {
    if (arg) r.state.voice = arg === "on";
    out = arg
      ? `Voice notes ${r.state.voice ? "ON 🎙️" : "OFF"}`
      : `Voice notes are ${r.state.voice ? "ON" : "OFF"}${voice.available() ? "" : " (not available on this server)"}`;
  } else {
    // .gc
    if (!isGroup) {
      out = "Type .gc on or .gc off inside the group you mean. Every group is separate.";
    } else {
      if (arg) r.state.groups[jid] = arg === "on";
      const info = await sock.groupMetadata(jid).catch(() => null);
      const label = info?.subject ? `"${info.subject}"` : "this group";
      out = arg
        ? `Group ${label}: ${r.state.groups[jid] ? "ACTIVE ✅" : "OFF 🛑"}`
        : `Group ${label} is ${r.state.groups[jid] ? "ACTIVE" : "OFF"}. Type .gc on / .gc off there`;
    }
  }

  if (arg || name === "gc") store.save(sessionId, "state", r.state);

  // Confirm in your own chat so nobody else sees it
  const self = jidNormalizedUser(sock.user?.id || jid);
  const sent = await sock.sendMessage(self, { text: out }).catch(() => null);
  markSent(r, sent);
}

/* ---------- entry point ---------- */

async function handle(sock, msg, { sessionId }) {
  if (!msg?.message) return;
  const r = rt(sessionId);

  const jid = msg.key.remoteJid;
  if (!jid || jid === "status@broadcast" || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) return;
  if (r.sentIds.has(msg.key.id)) return;

  const text = getText(msg).trim();
  const isGroup = jid.endsWith("@g.us");

  /* ---------- you typing from your own number ---------- */
  if (msg.key.fromMe) {
    const cmd = text.match(/^\.(ai|gc|voice)(?:\s+(on|off))?$/i);
    if (cmd) {
      await runCommand(sock, sessionId, r, msg, jid, cmd[1].toLowerCase(), (cmd[2] || "").toLowerCase());
      return;
    }
    if (text) {
      // You're talking in this chat yourself, so the bot gives you the floor
      r.ownerActive.set(jid, Date.now());
      if (isGroup && r.state.groups[jid]) {
        logGroup(r, jid, "Dave", text);
        gmeta(r, jid).lastMsgAt = Date.now();
      }
    }
    return;
  }

  /* ---------- everyone else ---------- */
  if (!r.state.ai || !text) return;

  const stamp = timestampSeconds(msg);
  if (stamp && Date.now() / 1000 - stamp > config.maxMessageAgeSeconds) return; // old backlog, ignore

  let job;

  if (isGroup) {
    if (!config.groupsEnabled || !r.state.groups[jid]) return; // this group is OFF

    const sender = senderOf(msg);
    const name = msg.pushName || "Someone";
    const meta = gmeta(r, jid);
    meta.lastMsgAt = Date.now();
    if (sender) meta.speakers.set(sender, { name, at: Date.now() });
    logGroup(r, jid, name, text.replace(/@\d+/g, "").trim() || text);

    const ctx = normalizeMessageContent(msg.message)?.extendedTextMessage?.contextInfo;
    const mine = [sock.user?.id, sock.user?.lid].filter(Boolean).map(jidNormalizedUser);
    const mentioned = (ctx?.mentionedJid || []).map(jidNormalizedUser).some((j) => mine.includes(j));
    const repliedToMe =
      ctx?.participant && mine.includes(jidNormalizedUser(ctx.participant)) && r.sentIds.has(ctx.stanzaId);

    let mode = null;
    if (mentioned || repliedToMe) mode = "tagged";
    else if (shouldJoin(r, jid, text)) mode = "join";
    if (!mode) return;

    job = () => respondGroup(sock, sessionId, r, msg, jid, mode);
  } else {
    // You replied in this chat a moment ago, so don't talk over yourself
    if (Date.now() - (r.ownerActive.get(jid) || 0) < config.humanTakeoverSeconds * 1000) return;
    job = () => respondPrivate(sock, sessionId, r, msg, jid, text);
  }

  // One reply at a time per chat, in order
  const previous = r.queues.get(jid) || Promise.resolve();
  const next = previous.then(job).catch((error) => console.error(`[${sessionId}] reply failed:`, error.message));
  r.queues.set(jid, next);
}

module.exports = { handle, forget, isAiOn, startTimers, reviveCheck };

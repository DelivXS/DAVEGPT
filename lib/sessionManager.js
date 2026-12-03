"use strict";
/**
 * Multi-session WhatsApp connection manager (same pairing-code flow as SYXBUG MD).
 * One Baileys socket per paired number, persisted in ./sessions/<number>.
 */

const fs = require("fs");
const path = require("path");
const pino = require("pino");
const { Boom } = require("@hapi/boom");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  Browsers,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
} = require("@whiskeysockets/baileys");

const config = require("../config");
const ai = require("./aiHandler");

const SESSIONS_ROOT = path.resolve(config.sessionsDirectory);
const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL || "silent" });

const BASE_DELAY = Math.max(1000, config.reconnectBaseDelayMs);
const MAX_DELAY = Math.max(BASE_DELAY, config.reconnectMaxDelayMs);
const PAIRING_TIMEOUT = Math.max(30000, config.pairingTimeoutMs);
const PAIRING_WAIT = Math.max(500, config.pairingWaitMs);

fs.mkdirSync(SESSIONS_ROOT, { recursive: true });

const sessions = new Map(); // number -> entry
const pendingPairings = new Map();
let cachedVersion = null;
let versionAt = 0;

const cleanNumber = (v) => String(v || "").replace(/\D/g, "");
const isValidNumber = (v) => /^\d{8,15}$/.test(cleanNumber(v));
const dirOf = (id) => path.join(SESSIONS_ROOT, id);
const isCurrent = (id, entry) => sessions.get(id) === entry;

function wipeDir(id) {
  try {
    fs.rmSync(dirOf(id), { recursive: true, force: true });
  } catch (error) {
    console.error(`[${id}] failed to remove session dir:`, error.message);
  }
}

function disconnectCode(lastDisconnect) {
  if (!lastDisconnect?.error) return undefined;
  try {
    return new Boom(lastDisconnect.error).output?.statusCode;
  } catch {
    return undefined;
  }
}

function clearTimer(entry) {
  if (entry?.reconnectTimer) {
    clearTimeout(entry.reconnectTimer);
    entry.reconnectTimer = null;
  }
}

async function waVersion() {
  if (cachedVersion && Date.now() - versionAt < 6 * 60 * 60 * 1000) return cachedVersion;
  try {
    const fetchVersion = fetchLatestWaWebVersion || fetchLatestBaileysVersion;
    const result = await fetchVersion();
    if (Array.isArray(result?.version) && result.version.length) {
      cachedVersion = result.version;
      versionAt = Date.now();
    }
  } catch (error) {
    console.error("[Baileys] could not fetch WhatsApp Web version:", error.message);
  }
  return cachedVersion || undefined;
}

async function connect(rawNumber, options = {}) {
  const id = cleanNumber(rawNumber);
  if (!isValidNumber(id)) throw new Error("Invalid phone number. Use country code and digits only.");

  fs.mkdirSync(dirOf(id), { recursive: true });

  const existing = sessions.get(id);
  if (existing?.sock && !options.forceNew && !existing.stopping) return existing;
  if (existing?.sock) {
    existing.stopping = true;
    clearTimer(existing);
    try {
      existing.sock.end(undefined);
    } catch {}
    if (isCurrent(id, existing)) sessions.delete(id);
  }

  const { state, saveCreds } = await useMultiFileAuthState(dirOf(id));
  const version = await waVersion();

  const sock = makeWASocket({
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: Browsers.ubuntu("Chrome"),
    version,
    keepAliveIntervalMs: 25000,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    markOnlineOnConnect: false, // running the bot never shows you as "online"
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
  });

  const entry = {
    sessionId: id,
    sock,
    registered: Boolean(state.creds.registered),
    pairing: false,
    reconnecting: false,
    retryCount: 0,
    stopping: false,
    reconnectTimer: null,
  };
  sock.sessionId = id;
  sessions.set(id, entry);

  sock.ev.on("creds.update", async () => {
    try {
      await saveCreds();
      if (state.creds.registered) {
        entry.registered = true;
        entry.pairing = false;
      }
    } catch (error) {
      console.error(`[${id}] failed to save credentials:`, error.message);
    }
  });

  sock.ev.on("connection.update", async (update) => {
    if (!isCurrent(id, entry)) return;
    const { connection, lastDisconnect } = update;

    if (connection === "open") {
      entry.registered = true;
      entry.pairing = false;
      entry.reconnecting = false;
      entry.retryCount = 0;
      clearTimer(entry);
      console.log(`✅ [${id}] connected — ${config.botName} (AI ${ai.isAiOn(id) ? "ON" : "OFF"})`);
      ai.startTimers(sock, id); // wakes quiet groups that are switched on
      return;
    }

    if (connection !== "close" || entry.stopping) return;

    const code = disconnectCode(lastDisconnect);
    console.error(`[${id}] connection closed. Code: ${code ?? "unknown"}`);

    const loggedOut =
      code === DisconnectReason.loggedOut || code === DisconnectReason.badSession || code === 401;
    if (loggedOut && !entry.pairing) {
      console.log(`[${id}] session no longer valid, removing it.`);
      sessions.delete(id);
      wipeDir(id);
      ai.forget(id);
      return;
    }
    if (entry.pairing && !entry.registered) return;

    scheduleReconnect(id, entry);
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify" || !Array.isArray(messages)) return;
    for (const msg of messages) {
      if (!msg?.message || !isCurrent(id, entry)) continue;
      try {
        await ai.handle(sock, msg, { sessionId: id });
      } catch (error) {
        console.error(`[${id}] message handling error:`, error.stack || error.message);
      }
    }
  });

  return entry;
}

function scheduleReconnect(id, entry) {
  if (!entry || !isCurrent(id, entry) || entry.stopping || entry.reconnecting) return;
  if (entry.pairing && !entry.registered) return;

  entry.reconnecting = true;
  entry.retryCount += 1;
  const delay = Math.min(BASE_DELAY * 2 ** (entry.retryCount - 1), MAX_DELAY) + Math.floor(Math.random() * 1000);
  console.log(`[${id}] reconnecting in ${Math.ceil(delay / 1000)}s (attempt ${entry.retryCount}).`);

  entry.reconnectTimer = setTimeout(async () => {
    entry.reconnectTimer = null;
    if (!isCurrent(id, entry) || entry.stopping) return;
    try {
      await connect(id, { forceNew: true });
    } catch (error) {
      console.error(`[${id}] reconnect failed:`, error.message);
      if (isCurrent(id, entry)) {
        entry.reconnecting = false;
        scheduleReconnect(id, entry);
      }
    }
  }, delay);
  if (typeof entry.reconnectTimer.unref === "function") entry.reconnectTimer.unref();
}

/* ---------------- Pairing code (Telegram /pair calls this) ---------------- */

async function requestPairing(rawNumber) {
  const id = cleanNumber(rawNumber);
  if (!isValidNumber(id)) throw new Error("Provide a valid phone number with country code.");
  if (pendingPairings.has(id)) throw new Error("A pairing request is already active for this number.");

  const existing = sessions.get(id);
  if (existing?.registered) throw new Error(`${id} is already paired. Unpair it first.`);
  if (existing) {
    existing.stopping = true;
    clearTimer(existing);
    try {
      existing.sock.end(undefined);
    } catch {}
    sessions.delete(id);
  }
  wipeDir(id);

  const job = (async () => {
    const entry = await connect(id, { forceNew: true });
    entry.pairing = true;
    await new Promise((resolve) => setTimeout(resolve, PAIRING_WAIT));
    if (!isCurrent(id, entry)) throw new Error("Pairing session was replaced.");

    const raw = await entry.sock.requestPairingCode(id);
    if (!raw) throw new Error("WhatsApp returned an empty pairing code.");
    const code = String(raw).match(/.{1,4}/g)?.join("-") || String(raw);
    console.log(`[${id}] pairing code generated: ${code}`);

    const timeout = setTimeout(() => {
      const current = sessions.get(id);
      if (current === entry && current.pairing && !current.registered) {
        console.log(`[${id}] pairing request expired.`);
        current.stopping = true;
        try {
          current.sock.end(undefined);
        } catch {}
        sessions.delete(id);
        wipeDir(id);
      }
    }, PAIRING_TIMEOUT);
    if (typeof timeout.unref === "function") timeout.unref();

    return code;
  })();

  pendingPairings.set(id, job);
  try {
    return await job;
  } catch (error) {
    const current = sessions.get(id);
    if (current && !current.registered) {
      current.stopping = true;
      try {
        current.sock.end(undefined);
      } catch {}
      sessions.delete(id);
      wipeDir(id);
    }
    throw new Error(`Pairing failed: ${error.message || "Unknown WhatsApp error"}`);
  } finally {
    pendingPairings.delete(id);
  }
}

/* ---------------- Restore / delete / list ---------------- */

async function restoreAll() {
  const folders = fs
    .readdirSync(SESSIONS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter(isValidNumber)
    .filter((id) => fs.existsSync(path.join(dirOf(id), "creds.json")))
    .sort();

  const restored = [];
  let cursor = 0;
  async function worker() {
    while (cursor < folders.length) {
      const id = folders[cursor++];
      try {
        console.log(`[${id}] restoring saved session...`);
        await connect(id);
        restored.push(id);
      } catch (error) {
        console.error(`[${id}] restore failed:`, error.message);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(config.restoreConcurrency, folders.length) }, worker));
  return restored.sort();
}

async function deleteOne(rawNumber) {
  const id = cleanNumber(rawNumber);
  if (!isValidNumber(id)) throw new Error("Invalid session number. Use country code and digits only.");

  const entry = sessions.get(id);
  if (!entry && !fs.existsSync(dirOf(id))) throw new Error(`No session found for ${id}.`);

  if (entry) {
    entry.stopping = true;
    clearTimer(entry);
    try {
      await entry.sock.logout();
    } catch {}
    try {
      entry.sock.end(undefined);
    } catch {}
  }
  sessions.delete(id);
  pendingPairings.delete(id);
  wipeDir(id);
  ai.forget(id);
  return true;
}

function listSessions() {
  return [...sessions.values()]
    .map((e) => ({
      sessionId: e.sessionId,
      number: e.sessionId,
      registered: Boolean(e.registered),
      pairing: Boolean(e.pairing),
      ai: ai.isAiOn(e.sessionId),
    }))
    .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
}

module.exports = { connect, restoreAll, requestPairing, deleteOne, listSessions };

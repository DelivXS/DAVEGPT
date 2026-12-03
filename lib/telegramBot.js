"use strict";
const { Telegraf } = require("telegraf");
const sessions = require("./sessionManager");

const OWNER_ID = String(process.env.TELEGRAM_OWNER_ID || "");

const menu = `𓆩 🧠 DAVE ASSISTANT 🧠 𓆪
TELEGRAM PAIRING SYSTEM

WELCOME

Link your WhatsApp to Dave Assistant, the AI that replies for you in your voice.

Status: Online
Platform: Telegram

『 PAIRING COMMANDS 』

/start — Start the bot
/pair 234xxxxxxxxxx — Generate pairing code
/depair 234xxxxxxxxxx — Unpair session
/sessions — View active sessions

『 EXTRA COMMANDS 』

/help — Command guide
/ping — Check response speed
/status — Bot status
/id — Show your Telegram ID

『 ON WHATSAPP 』

.ai on / .ai off — Everything on or off
.gc on / .gc off — This group on or off (each group separate)
.gc mute / antilink / welcome / stats — Group management
.tagall — Tag everyone in a group
.voice on / .voice off — Voice notes
.status — Quick status

POWERED BY DAVE`;

const helpText = `Telegram controls:

/start — Show menu
/pair 234xxxxxxxxxx — Generate WhatsApp pairing code
/depair 234xxxxxxxxxx — Remove one session
/sessions — List sessions
/ping — Check response speed
/status — Show service status
/id — Show your Telegram ID

After pairing, the AI replies in private chats on its own. Type these in WhatsApp from your own number:
.ai on / .ai off — everything
.gc on / .gc off — inside a group, switches that group (groups start OFF)
.gc mute|unmute, .gc antilink on|off, .gc welcome on|off, .gc stats
.tagall <text> — tag everyone in the group
.voice on / .voice off — voice notes
.status — quick status`;

const isOwner = (ctx) => Boolean(OWNER_ID) && String(ctx.from?.id) === OWNER_ID;
// If TELEGRAM_OWNER_ID is set, pairing controls are private to you. If not set, they are open (set it!).
const allowed = (ctx) => !OWNER_ID || isOwner(ctx);
const arg = (ctx) => String(ctx.message?.text || "").split(/\s+/).slice(1).join(" ").trim();

function startTelegram() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn("TELEGRAM_BOT_TOKEN is not set; Telegram pairing bot disabled.");
    return null;
  }
  const bot = new Telegraf(token);

  bot.command("start", (ctx) => ctx.reply(menu));
  bot.command("menu", (ctx) => ctx.reply(menu));
  bot.command("help", (ctx) => ctx.reply(helpText));
  bot.command("ping", async (ctx) => {
    const started = Date.now();
    const m = await ctx.reply("Pong");
    return ctx.telegram.editMessageText(ctx.chat.id, m.message_id, undefined, `Pong: ${Date.now() - started}ms`).catch(() => {});
  });
  bot.command("status", (ctx) =>
    ctx.reply(`DAVE ASSISTANT: Online\nPlatform: Telegram + WhatsApp\nSessions: ${sessions.listSessions().length}`)
  );
  bot.command("id", (ctx) => ctx.reply(`Your Telegram ID: ${ctx.from.id}\nChat ID: ${ctx.chat.id}`));

  bot.command("pair", async (ctx) => {
    if (!allowed(ctx)) return ctx.reply("Owner-only command.");
    const number = arg(ctx).replace(/\D/g, "");
    if (!number) return ctx.reply("Usage: /pair 234xxxxxxxxxx");
    try {
      await ctx.reply("Generating your pairing code...");
      const code = await sessions.requestPairing(number);
      return ctx.reply(
        `Pairing code for ${number}: ${code}\n\nWhatsApp → Linked Devices → Link a Device → Link with phone number instead.\n\nOnce linked, the AI replies in private chats on its own. In a group, type .gc on from your WhatsApp to switch that group on. .ai off silences everything.`
      );
    } catch (error) {
      return ctx.reply(`Pairing failed: ${error.message}`);
    }
  });

  bot.command("depair", async (ctx) => {
    if (!allowed(ctx)) return ctx.reply("Owner-only command.");
    const number = arg(ctx).replace(/\D/g, "");
    if (!number) return ctx.reply("Usage: /depair 234xxxxxxxxxx");
    try {
      await sessions.deleteOne(number);
      return ctx.reply(`Session ${number} removed.`);
    } catch (error) {
      return ctx.reply(error.message);
    }
  });

  bot.command("sessions", (ctx) => {
    if (!allowed(ctx)) return ctx.reply("Owner-only command.");
    const list = sessions.listSessions();
    return ctx.reply(
      list.length
        ? list.map((x) => `${x.number} — ${x.registered ? "connected" : "pairing"} — AI ${x.ai ? "ON" : "OFF"}`).join("\n")
        : "No active sessions."
    );
  });

  bot.catch((error) => console.error("[telegram]", error.stack || error.message));
  // Never let a Telegram problem (bad token, token already used by another running bot) take WhatsApp down
  bot.launch().catch((error) => console.error("[telegram] launch failed:", error.message));
  console.log("Telegram pairing bot running");
  return bot;
}

module.exports = { startTelegram };

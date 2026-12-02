# Dave Assistant

WhatsApp AI that replies for you, in your voice, while you're away. Built on Baileys + OpenRouter (free models), paired through a **Telegram bot**, same flow as SYXBUG MD.

## How it works
1. In Telegram, open your bot and send `/pair 234xxxxxxxxxx` (your WhatsApp number, country code, digits only).
2. The bot replies with a pairing code. In WhatsApp: **Linked Devices → Link a Device → Link with phone number instead**, then enter the code.
3. The AI is **ON** as soon as you're paired. From that WhatsApp number, send **`.ai off`** to silence it and **`.ai on`** to bring it back (the confirmation always lands in your own chat).

`.ai on` / `.ai off` is the only command. There is no command that makes the AI talk. It just replies.

## Hosting (Bothost.net or any Node host)
Deployed the same way as SYXBUG MD: the repo has a `Dockerfile` (Node 20, `yarn start`, port 3000) and a `docker-compose.yml`. Point the host at this repo and set the environment variables below.
- Without Docker: Node **20 or newer**, start command `npm start`.
- Use a **different Telegram bot token** from your Syxbug bot. Two programs can't poll the same bot at once.
- Keep `sessions/` and `data/` on **persistent storage**. If the host wipes files on every redeploy, you'll have to re-pair and chat memory resets. Point `SESSIONS_DIR` and `DATA_DIR` at the persistent folder if the host gives you one.
- Run only **one** copy of the bot per paired number.

## What the AI does when ON
- **Private chats:** welcome message first (new chat, and again after 24h of silence), then in-character replies with memory per chat (saved to disk, survives restarts). It keeps conversations going.
- **Groups:** only answers when you're @tagged or someone replies to the bot's message.
- **AI off:** the bot is completely silent.

## Setup
```
npm install
cp .env.example .env     # fill in the values
npm start
```
Needs Node 20+. Variables (see `.env.example`):

| Variable | What it is |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Token from @BotFather |
| `TELEGRAM_OWNER_ID` | Your Telegram ID (send `/id` to the bot). When set, only you can pair/unpair. **Set this.** |
| `OPENROUTER_API_KEY` | Key from openrouter.ai/keys |
| `PHOTO_URLS` | Direct image links, comma-separated. Sent one at a time, **view-once**, only when someone asks for a pic in a private chat. Never sent to a chat that says they're under 18 |
| `OPENROUTER_MODEL` | Optional. Empty = auto-pick a working free model and fall back to others if one is rate-limited |

Host it somewhere that stays on (VPS, Railway, Render, Termux). Keep the `sessions/` and `data/` folders on persistent storage so you stay paired and chat memory survives.

## Make it sound like you
Edit `persona.js` (welcome message + personality prompt).

## Security
- **Never commit `.env`**, `sessions/` or `data/` (already in `.gitignore`).
- Anyone with your OpenRouter or Telegram token can use them. If a token was ever pasted in a chat or committed, revoke it and make a new one.
- Unofficial WhatsApp libraries carry some ban risk. Keep it to replies, no mass messaging.
- If someone sincerely asks, the AI says it's Dave's assistant.

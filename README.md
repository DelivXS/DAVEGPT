# Dave Assistant

WhatsApp AI that chats as Dave: nonchalant, sharp, roasts hard. Built on Baileys + OpenRouter (free models), paired from its own **web dashboard** — no Telegram involved.

## Pairing
1. Open `https://<your-host>/` in a browser (whatever URL Bothost.net gives the deploy).
2. Enter your `ADMIN_TOKEN` to unlock the dashboard.
3. Type your WhatsApp number (country code, digits only) and click **Get pairing code**.
4. In WhatsApp: **Linked Devices → Link a Device → Link with phone number instead**, then enter the code shown.
5. The AI is **ON** straight after pairing. The same dashboard lists every paired number and lets you unpair one with a click.

## Commands (type them from your own WhatsApp number)
| Command | What it does |
|---|---|
| `.ai on` / `.ai off` | Everything on or off |
| `.gc on` / `.gc off` | Switch **the group you type it in** on or off. Every group is separate and starts **OFF** |
| `.voice on` / `.voice off` | Voice notes on or off |
| `.status` | Quick status report (sent to your own chat) |
| `.tagall <text>` | Tags every member of the group you type it in |
| `.gc mute` / `.gc unmute` | Only admins can send / everyone can send (needs admin) |
| `.gc antilink on` / `off` | Deletes links from non-admins and warns them (needs admin). Off by default |
| `.gc welcome on` / `off` | Welcomes new members with a tag (on by default in active groups) |
| `.gc stats` | Top talkers in the group since the bot started |
| `.gc` | Shows that group's settings |

Confirmations always land in your own chat, so nobody else sees them. There is no command that makes the AI talk: it just replies.

## What it does
- **Private chats:** replies to everyone in Dave's voice, remembers each chat (saved to disk), and keeps the conversation going. Each new chat gets its own fresh first message.
- **Voice notes:** sends a short reply as a voice note when someone asks for one, and now and then on its own (`VOICE_CHANCE`).
- **Photos:** sends your photos view-once, only when someone asks (`PHOTO_URLS`).
- **Groups (when `.gc on`):** answers when tagged or replied to, jumps into conversations by tagging the person who spoke, and wakes the group up with a tagged question or roast after it has been quiet for a few hours (daytime only). It skips serious topics, ignores other bots' commands, and stays quiet while you are talking in that chat yourself.
- **Toasting:** flirting and asking for a picture only happen in private chats with someone who has said they're 18 or older, and the picture is asked for at most once and dropped if she declines. If someone's age is unknown it stays friendly and asks her age first. Anyone who says they're under 18 gets friendly chat only. It never asks anyone in a group for a picture.
- **Personal facts** (`DAVE_FACTS`) are shared only when someone asks.
- **New members** in an active group get a tagged welcome.
- **Never reveals** where Dave lives or is from.
- If someone sincerely asks whether they're talking to a bot, it answers honestly in one short line and carries on. It never claims to be human.

## Setup
```
npm install
cp .env.example .env     # fill in the values
npm start
```
Node 20+, and **ffmpeg** for voice notes (the Dockerfile installs it).

| Variable | What it is |
|---|---|
| `ADMIN_TOKEN` | Password for the pairing dashboard. **Set this** — without it a new one is generated every restart and only printed to your host's logs |
| `OPENROUTER_API_KEY` | Key from openrouter.ai/keys |
| `OPENROUTER_MODEL` | Optional. Empty = auto-pick a working free model and fall back to others |
| `PHOTO_URLS` | Direct image links, comma-separated |
| `DAVE_FACTS` | Personal facts about Dave, separated by `\|`. Kept in settings, not in this public repo. Shared only when someone asks |
| `VOICE_CHANCE` | 0 to 1, how often a short reply becomes a voice note (default 0.15) |
| `VOICE_PITCH` | Voice depth, below 1 = deeper (default 0.82), 1 = untouched |
| `GROUP_CHAT_CHANCE` | 0 to 1, chance of joining a group conversation uninvited (default 0.25) |

More tuning (`GROUP_MAX_PER_HOUR`, `REVIVE_AFTER_HOURS`, `REVIVE_FROM_HOUR`, ...) is in `config.js`.

**Free model limit:** OpenRouter free models allow 50 requests a day (1,000 after buying $10 of credits), reset at 00:00 UTC. Every reply, every group decision and every wake-up uses one request, so lower `GROUP_CHAT_CHANCE` if you stay on 50.

## Hosting (Bothost.net or any Node host)
`Dockerfile` (Node 20, ffmpeg, `yarn start`, port 3000) and `docker-compose.yml`.
- Set `ADMIN_TOKEN` in the host's environment settings so the dashboard login survives redeploys.
- Keep `sessions/` and `data/` on **persistent storage**, or you'll have to re-pair after a redeploy and chat memory resets.
- Run only one copy of the bot per paired number.
- Expose port 3000 (or your `PORT`) so you can reach the dashboard; put it behind HTTPS if your host doesn't already.

## Make it sound like you
Edit `persona.js`.

## Security and safety
- The dashboard at `/` is the only way to pair or unpair a number — anyone with your `ADMIN_TOKEN` can do both, so treat it like a password and don't share the URL casually.
- **Never commit `.env`**, `sessions/` or `data/` (already ignored).
- Revoke any token that was ever pasted in a chat or committed, and make a new one.
- Unofficial WhatsApp libraries carry some ban risk. Unprompted group messages raise it, so keep the limits low and only switch on groups where people are fine with it.
- In groups that are switched on, recent messages are sent to the AI provider to write replies.

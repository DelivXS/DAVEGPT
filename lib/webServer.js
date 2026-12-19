"use strict";
/**
 * Pairing dashboard — replaces the old Telegram control bot.
 * One small HTTP server: a web page to request/manage WhatsApp pairing
 * codes, protected by a bearer admin token (no deps beyond Node's http).
 */

const http = require("http");
const crypto = require("crypto");
const config = require("../config");
const sessions = require("./sessionManager");

const MAX_BODY_BYTES = 10_000;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    let bytes = 0;
    req.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error("Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string";
  const payload = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, {
    "content-type": isJson ? "application/json" : "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

// Constant-time-ish compare so the token can't be guessed via timing.
function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function authorized(req) {
  const header = req.headers.authorization || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : "";
  return tokenMatches(bearer, config.adminToken);
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${config.botName} — Pairing</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #0b0d12; color: #e8eaed;
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    padding: 24px;
  }
  .card {
    width: 100%; max-width: 420px; background: #14161d; border: 1px solid #262a35;
    border-radius: 14px; padding: 28px;
  }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p.sub { color: #9aa0ac; margin: 0 0 20px; font-size: 13px; }
  label { display: block; font-size: 12px; color: #9aa0ac; margin: 14px 0 6px; }
  input {
    width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid #2d323f;
    background: #0e1016; color: #e8eaed; font-size: 14px;
  }
  button {
    width: 100%; margin-top: 18px; padding: 11px; border-radius: 8px; border: none;
    background: #4c7cf0; color: white; font-size: 14px; font-weight: 600; cursor: pointer;
  }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button.secondary { background: #2d323f; margin-top: 8px; }
  button.danger { background: #c0392b; }
  .msg { margin-top: 14px; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
  .msg.err { color: #ff8a80; }
  .msg.ok { color: #7fd99a; }
  .code { font-size: 22px; letter-spacing: 2px; font-weight: 700; margin-top: 6px; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
  td, th { text-align: left; padding: 6px 4px; border-bottom: 1px solid #262a35; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; }
  .pill.on { background: #1d3a26; color: #7fd99a; }
  .pill.off { background: #3a1d1d; color: #ff8a80; }
  .pill.pairing { background: #3a321d; color: #ffd27f; }
  #gate, #app { display: none; }
</style>
</head>
<body>
  <div class="card" id="gate">
    <h1>${config.botName}</h1>
    <p class="sub">Enter the admin token to open the pairing dashboard.</p>
    <label for="tok">Admin token</label>
    <input id="tok" type="password" placeholder="Paste your ADMIN_TOKEN">
    <button id="enter">Unlock</button>
    <div class="msg err" id="gateMsg"></div>
  </div>

  <div class="card" id="app">
    <h1>${config.botName}</h1>
    <p class="sub">Pair a WhatsApp number, or manage existing sessions.</p>

    <label for="num">Phone number (country code, digits only)</label>
    <input id="num" placeholder="234xxxxxxxxxx">
    <button id="pairBtn">Get pairing code</button>
    <div class="msg" id="pairMsg"></div>

    <table id="sessionsTable">
      <thead><tr><th>Number</th><th>Status</th><th>AI</th><th></th></tr></thead>
      <tbody></tbody>
    </table>
    <button class="secondary" id="refreshBtn">Refresh</button>
  </div>

<script>
(() => {
  const gate = document.getElementById("gate");
  const app = document.getElementById("app");
  const tokenInput = document.getElementById("tok");
  const gateMsg = document.getElementById("gateMsg");

  let token = sessionStorage.getItem("dashToken") || "";

  function api(path, options = {}) {
    return fetch(path, {
      ...options,
      headers: { "content-type": "application/json", authorization: "Bearer " + token, ...(options.headers || {}) },
    }).then(async (r) => {
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || ("Request failed (" + r.status + ")"));
      return body;
    });
  }

  function showApp() {
    gate.style.display = "none";
    app.style.display = "block";
    loadSessions();
  }

  async function tryToken(t) {
    token = t;
    try {
      await api("/api/sessions");
      sessionStorage.setItem("dashToken", token);
      showApp();
    } catch (error) {
      gateMsg.textContent = error.message === "Unauthorized" ? "Wrong token." : error.message;
      sessionStorage.removeItem("dashToken");
    }
  }

  document.getElementById("enter").addEventListener("click", () => tryToken(tokenInput.value.trim()));
  tokenInput.addEventListener("keydown", (e) => { if (e.key === "Enter") tryToken(tokenInput.value.trim()); });

  async function loadSessions() {
    const tbody = document.querySelector("#sessionsTable tbody");
    try {
      const { sessions } = await api("/api/sessions");
      tbody.innerHTML = sessions.length
        ? sessions.map((s) => \`
            <tr>
              <td>\${s.number}</td>
              <td><span class="pill \${s.registered ? "on" : s.pairing ? "pairing" : "off"}">\${s.registered ? "connected" : s.pairing ? "pairing" : "offline"}</span></td>
              <td><span class="pill \${s.ai ? "on" : "off"}">\${s.ai ? "ON" : "OFF"}</span></td>
              <td><button class="danger" data-unpair="\${s.number}" style="width:auto;margin:0;padding:4px 10px;font-size:12px;">Unpair</button></td>
            </tr>\`).join("")
        : '<tr><td colspan="4" style="color:#9aa0ac;">No sessions yet.</td></tr>';
      tbody.querySelectorAll("[data-unpair]").forEach((btn) => {
        btn.addEventListener("click", () => unpair(btn.getAttribute("data-unpair")));
      });
    } catch (error) {
      tbody.innerHTML = '<tr><td colspan="4" style="color:#ff8a80;">' + error.message + "</td></tr>";
    }
  }

  async function unpair(number) {
    if (!confirm("Unpair " + number + "? This removes its saved session.")) return;
    try {
      await api("/api/unpair", { method: "POST", body: JSON.stringify({ number }) });
      loadSessions();
    } catch (error) {
      alert(error.message);
    }
  }

  document.getElementById("refreshBtn").addEventListener("click", loadSessions);

  document.getElementById("pairBtn").addEventListener("click", async () => {
    const num = document.getElementById("num").value.trim();
    const msg = document.getElementById("pairMsg");
    const btn = document.getElementById("pairBtn");
    msg.className = "msg";
    msg.textContent = "";
    if (!num) { msg.className = "msg err"; msg.textContent = "Enter a number first."; return; }
    btn.disabled = true;
    msg.textContent = "Requesting pairing code...";
    try {
      const { code } = await api("/api/pair", { method: "POST", body: JSON.stringify({ number: num }) });
      msg.className = "msg ok";
      msg.innerHTML = "WhatsApp → Linked Devices → Link a Device → Link with phone number instead, then enter:<div class=\\"code\\">" + code + "</div>";
      loadSessions();
    } catch (error) {
      msg.className = "msg err";
      msg.textContent = error.message;
    } finally {
      btn.disabled = false;
    }
  });

  if (token) tryToken(token); else gate.style.display = "block";
})();
</script>
</body>
</html>`;

function startWebServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");

      if (req.method === "GET" && url.pathname === "/") {
        return send(res, 200, DASHBOARD_HTML);
      }

      if (req.method === "GET" && url.pathname === "/health") {
        return send(res, 200, `${config.botName} is running\n`);
      }

      if (url.pathname.startsWith("/api/")) {
        if (!config.adminToken) return send(res, 503, { error: "ADMIN_TOKEN is not set on the server." });
        if (!authorized(req)) return send(res, 401, { error: "Unauthorized" });

        if (req.method === "GET" && url.pathname === "/api/sessions") {
          return send(res, 200, { sessions: sessions.listSessions() });
        }

        if (req.method === "POST" && url.pathname === "/api/pair") {
          const body = await readJsonBody(req);
          try {
            const code = await sessions.requestPairing(body.number);
            return send(res, 200, { code });
          } catch (error) {
            return send(res, 400, { error: error.message });
          }
        }

        if (req.method === "POST" && url.pathname === "/api/unpair") {
          const body = await readJsonBody(req);
          try {
            await sessions.deleteOne(body.number);
            return send(res, 200, { ok: true });
          } catch (error) {
            return send(res, 400, { error: error.message });
          }
        }
      }

      return send(res, 404, { error: "Not found" });
    } catch (error) {
      console.error("[webServer]", error.stack || error.message);
      return send(res, 500, { error: "Internal error" });
    }
  });

  server.listen(config.port, "0.0.0.0", () => {
    console.log(`Pairing dashboard listening on :${config.port}`);
  });

  return server;
}

module.exports = { startWebServer };

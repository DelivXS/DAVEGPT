"use strict";
const config = require("../config");

const API = "https://openrouter.ai/api/v1";

// Used only if the live model list can't be fetched
const FALLBACK_MODELS = [
  "meta-llama/llama-3.3-70b-instruct:free",
  "openai/gpt-oss-20b:free",
  "google/gemma-3-27b-it:free",
  "deepseek/deepseek-chat-v3-0324:free",
  "qwen/qwen3-235b-a22b:free",
  "mistralai/mistral-small-3.2-24b-instruct:free",
];

// Preferred families first, tiny/special-purpose models excluded
const PREFER = [/llama-3\.3-70b/i, /gpt-oss/i, /gemini/i, /deepseek/i, /qwen/i, /mistral/i, /llama/i, /gemma/i];
const EXCLUDE = /lfm|toolcall|embed|guard|moderation|(^|[^0-9])(0\.5|1|1\.5|1\.7|2|3)b([^a-z]|$)|vision-only|ocr/i;

let cache = { ids: [], at: 0 };
let lastGood = null;
const CACHE_MS = 30 * 60 * 1000;

async function freeModels() {
  if (cache.ids.length && Date.now() - cache.at < CACHE_MS) return cache.ids;
  try {
    const res = await fetch(`${API}/models`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { data } = await res.json();
    const ids = data
      .filter((m) => m.id.endsWith(":free") && !EXCLUDE.test(m.id))
      .filter((m) => (m.architecture?.output_modalities || ["text"]).includes("text"))
      .sort((a, b) => {
        const rank = (id) => {
          const i = PREFER.findIndex((r) => r.test(id));
          return i === -1 ? PREFER.length : i;
        };
        return rank(a.id) - rank(b.id) || (b.context_length || 0) - (a.context_length || 0);
      })
      .map((m) => m.id);
    if (ids.length) cache = { ids, at: Date.now() };
  } catch (error) {
    console.warn("[openrouter] could not fetch model list:", error.message);
  }
  return cache.ids.length ? cache.ids : FALLBACK_MODELS;
}

function clean(text) {
  return String(text || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();
}

async function callModel(model, system, messages) {
  const res = await fetch(`${API}/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(45000),
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.openrouterKey}`,
      "HTTP-Referer": "https://github.com/DelivXS/DAVEGPT",
      "X-Title": "Dave Assistant",
    },
    body: JSON.stringify({
      model,
      max_tokens: config.maxTokens,
      temperature: config.temperature,
      messages: [{ role: "system", content: system }, ...messages],
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`HTTP ${res.status} ${body.slice(0, 160)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const text = clean(data.choices?.[0]?.message?.content);
  if (!text) throw new Error("empty reply");
  return text;
}

/**
 * Ask the model. Tries the forced model (if set), the last model that worked,
 * then other free models, so one rate-limited model never silences the bot.
 */
async function chat(system, messages) {
  if (!config.openrouterKey) throw new Error("OPENROUTER_API_KEY is not set");

  const candidates = [];
  if (config.openrouterModel) candidates.push(config.openrouterModel);
  if (lastGood) candidates.push(lastGood);
  for (const id of await freeModels()) candidates.push(id);
  const tried = [...new Set(candidates)].slice(0, 6);

  let lastError;
  for (const model of tried) {
    try {
      const text = await callModel(model, system, messages);
      lastGood = model;
      return text;
    } catch (error) {
      lastError = error;
      console.warn(`[openrouter] ${model} failed: ${error.message}`);
      if (error.status === 401 || error.status === 402) break; // bad key / no credit: other models won't help
      if (model === lastGood) lastGood = null;
    }
  }
  throw lastError || new Error("no model available");
}

module.exports = { chat };

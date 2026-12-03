"use strict";
/**
 * Voice notes: text -> speech (Google Translate TTS) -> ogg/opus via ffmpeg -> WhatsApp voice note.
 * If anything is missing or fails, callers fall back to a normal text message.
 */

const { spawn, spawnSync } = require("child_process");
const config = require("../config");

let tts = null;
try {
  tts = require("google-tts-api");
} catch {
  console.warn("[voice] google-tts-api is not installed: voice notes disabled.");
}

let ffmpegOk = null;
function hasFfmpeg() {
  if (ffmpegOk === null) {
    try {
      ffmpegOk = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
    } catch {
      ffmpegOk = false;
    }
    if (!ffmpegOk) console.warn("[voice] ffmpeg not found: voice notes disabled.");
  }
  return ffmpegOk;
}

function available() {
  return Boolean(tts) && hasFfmpeg();
}

// Remove things that sound bad when read aloud
function clean(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/@\d+/g, " ")
    .replace(/[\p{Extended_Pictographic}️‍]/gu, "")
    .replace(/[*_~`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function filterArgs() {
  const pitch = config.voicePitch;
  if (!pitch || pitch >= 0.99 || pitch < 0.5) return [];
  // Google TTS mp3 is 24 kHz: lowering the sample rate drops the pitch, atempo restores the speed
  return ["-af", `asetrate=${Math.round(24000 * pitch)},aresample=48000,atempo=${(1 / pitch).toFixed(3)}`];
}

function toOpus(mp3) {
  return new Promise((resolve, reject) => {
    const args = [
      "-loglevel", "error",
      "-i", "pipe:0",
      "-vn",
      ...filterArgs(),
      "-c:a", "libopus",
      "-b:a", "32k",
      "-ar", "48000",
      "-ac", "1",
      "-f", "ogg",
      "pipe:1",
    ];
    const proc = spawn("ffmpeg", args);
    const chunks = [];
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error("ffmpeg timed out"));
    }, 25000);

    proc.stdout.on("data", (c) => chunks.push(c));
    proc.stderr.on("data", (c) => (stderr += c));
    proc.stdin.on("error", () => {});
    proc.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      const out = Buffer.concat(chunks);
      if (code === 0 && out.length) resolve(out);
      else reject(new Error(`ffmpeg failed (${code}): ${stderr.slice(0, 200)}`));
    });
    proc.stdin.end(mp3);
  });
}

/** Returns an ogg/opus Buffer ready to send as a WhatsApp voice note. */
async function speak(text) {
  if (!available()) throw new Error("voice not available");
  const parts = await tts.getAllAudioBase64(text, {
    lang: config.voiceLang,
    slow: false,
    host: "https://translate.google.com",
    timeout: 15000,
    splitPunct: ",.?!;:",
  });
  const mp3 = Buffer.concat(parts.map((p) => Buffer.from(p.base64, "base64")));
  if (!mp3.length) throw new Error("empty audio");
  return toOpus(mp3);
}

module.exports = { available, clean, speak };

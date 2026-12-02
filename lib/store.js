"use strict";
const fs = require("fs");
const path = require("path");
const config = require("../config");

const DIR = path.resolve(config.dataDirectory);
fs.mkdirSync(DIR, { recursive: true });

const timers = new Map();
const fileFor = (sessionId, name) => path.join(DIR, `${sessionId}.${name}.json`);

function load(sessionId, name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(fileFor(sessionId, name), "utf8"));
  } catch {
    return fallback;
  }
}

// Debounced write so busy chats don't hammer the disk
function save(sessionId, name, data) {
  const key = `${sessionId}:${name}`;
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      try {
        fs.writeFileSync(fileFor(sessionId, name), JSON.stringify(data));
      } catch (error) {
        console.error(`[${sessionId}] could not save ${name}:`, error.message);
      }
    }, 800)
  );
}

function wipe(sessionId) {
  for (const name of ["state", "history"]) {
    clearTimeout(timers.get(`${sessionId}:${name}`));
    try {
      fs.rmSync(fileFor(sessionId, name), { force: true });
    } catch {}
  }
}

module.exports = { load, save, wipe };

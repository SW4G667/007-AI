"use strict";
const locks = new Map();
async function withKeyLock(key, work) {
  const previous = locks.get(key) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  locks.set(key, current);
  await previous;
  try { return await work(); }
  finally { release(); if (locks.get(key) === current) locks.delete(key); }
}
async function mapLimit(values, limit, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) { const value = values[next++]; await work(value); }
  }));
}
module.exports = { withKeyLock, mapLimit };

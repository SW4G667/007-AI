"use strict";

const { JsonDatabase } = require("wio.db");

// wio.db recusa "", null e undefined. Campos opcionais são removidos quando
// chegam vazios, preservando o comportamento esperado dos modais do Manager.
class SafeJsonDatabase extends JsonDatabase {
  set(key, value, autoWrite = true) {
    if (value === "" || value === null || value === undefined) {
      if (this.has(key)) this.delete(key, autoWrite);
      return null;
    }
    return super.set(key, value, autoWrite);
  }
}

module.exports = { SafeJsonDatabase };

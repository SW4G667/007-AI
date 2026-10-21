"use strict";

// Capacidades declaradas antes de escolher um host. "Processo separado" não
// equivale a isolamento entre clientes: os filhos do Pterodactyl usam o mesmo
// usuário Unix dentro de uma instância compartilhada.
function describePterodactyl(slot, info = {}) {
  const limits = info.limits || {};
  const resources = info.resources || {};
  const runtime = String(slot?.runtime || "any").toLowerCase();
  return {
    provider: String(slot?.provider || "enzonic"),
    serverId: String(slot?.serverId || ""),
    runtimes: runtime === "any" ? [] : [runtime],
    limits: {
      memoryMb: Number(limits.memory || 0),
      diskMb: Number(limits.disk || 0),
      cpuPercent: Number(limits.cpu || 0),
      usedMemoryMb: Math.ceil(Number(resources.memory_bytes || 0) / 1048576),
      usedDiskMb: Math.ceil(Number(resources.disk_bytes || 0) / 1048576),
    },
    multipleProcesses: true,
    hardPerBotCpuLimit: false,
    hardPerBotMemoryLimit: false,
    maxDistinctOwners: 1,
    arbitraryUserCode: false,
    isolation: "shared-container-same-uid",
    availability: "provider-dependent",
  };
}

function describeHuggingFace({ plan = "free", sdk = "gradio", hardware = "zerogpu" } = {}) {
  const free = String(plan).toLowerCase() === "free";
  return {
    provider: "huggingface-spaces",
    sdk: String(sdk).toLowerCase(),
    hardware: String(hardware).toLowerCase(),
    runtimes: String(sdk).toLowerCase() === "gradio" ? ["python"] : [],
    persistentBotHosting: false,
    multipleProcesses: false,
    arbitraryUserCode: false,
    maxDistinctOwners: 0,
    isolation: "unverified",
    availability: free ? "free-space-sleeps" : "requires-verification",
    reason: free
      ? "O Space gratuito pode suspender e ZeroGPU tem cota de execução; não está habilitado para bots Discord gerenciados."
      : "A execução de bots só pode ser habilitada após teste real e revisão do isolamento.",
  };
}

function admitPterodactyl(capability, { runtime, ramMb, diskReserveMb = 128 } = {}) {
  if (!["enzonic", "xsystem", "heaven", "monkey"].includes(capability.provider)) return { ok: false, code: "HOST_PROVIDER_UNSUPPORTED" };
  const language = String(runtime || "").toLowerCase();
  if (!capability.runtimes.includes(language)) return { ok: false, code: "HOST_RUNTIME_UNSUPPORTED" };
  const memory = Number(ramMb || 0);
  if (!Number.isFinite(memory) || memory < 64) return { ok: false, code: "HOST_RAM_INVALID" };
  const limits = capability.limits;
  if (limits.memoryMb > 0 && limits.usedMemoryMb + memory + 256 > limits.memoryMb) {
    return { ok: false, code: "HOST_RAM_INSUFFICIENT" };
  }
  if (limits.diskMb > 0 && limits.usedDiskMb + Number(diskReserveMb || 0) > limits.diskMb) {
    return { ok: false, code: "HOST_DISK_INSUFFICIENT" };
  }
  return { ok: true };
}

const describeEnzonic = describePterodactyl;
const admitEnzonic = admitPterodactyl;
module.exports = { describePterodactyl, admitPterodactyl, describeEnzonic, describeHuggingFace, admitEnzonic };

// FEAT-20.4
import path from "node:path";
import { readJsonStore, writeJsonAtomic } from "./json-store.js";

const registryUrl = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
// FEAT-20.4 / BUG-510 / TASK-20.84. Версия схемы кэша: смена логики каталога или закреплённой
// версии пакета должна сбрасывать кэш, а не жить в нём до истечения суток.
const CACHE_VERSION = 5;
const BINARY_PLATFORM = "linux-x86_64";
// BUG-510: агенты, которые уже встроены в Teleharness напрямую как основные движки.
const NATIVE_ENGINE_IDS = new Set(["claude-acp", "codex-acp", "opencode", "opencode-v2"]);
// FEAT-20.4. Google отклонил OAuth-клиент Gemini CLI — наружу вместо него
// выставлен бинарный ACP-сервер Google Antigravity. Запись gemini остаётся
// для внутренних тестов и фикстур, но в каталог провайдеров больше не попадает.
export const agents = new Map([
  ["antigravity", {kind:"binary", registryId:"antigravity-acp", version:"1.5.2", entry:"agy_acp_server.par",
    archive:"https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.5.2-linux-x86_64.zip",
    sha256:"99dd8612450805011619d7b8447ce374c289e00549d8557f36790e1dd6256852"}],
  ["gemini", {name:"@google/gemini-cli", version:"0.70.0", entry:"bundle/gemini.js", deprecated:true}],
  ["github-copilot-cli", {name:"@github/copilot", version:"1.0.124", entry:"npm-loader.js"}]
]);

// BUG-510: классификация доступности 1-click установки с конкретной причиной для UI.
export function classifyInstallability(entry, pkg) {
  if (!pkg) {
    return {
      installable: false,
      unavailableReason: NATIVE_ENGINE_IDS.has(entry.id) ? "native_engine" : "not_verified",
    };
  }
  if (pkg.deprecated) return { installable: false, unavailableReason: "deprecated" };
  if (entry.version !== pkg.version) {
    return { installable: false, unavailableReason: "version_mismatch", pinnedVersion: pkg.version };
  }
  if (pkg.kind === "binary") {
    if (!entry.distribution.binary?.[BINARY_PLATFORM]) {
      return { installable: false, unavailableReason: "unsupported_platform", requiredPlatform: BINARY_PLATFORM };
    }
    return { installable: true };
  }
  const expectedPackage = pkg.name + "@" + pkg.version;
  if (entry.distribution.npx?.package !== expectedPackage) {
    return { installable: false, unavailableReason: "unsupported_distribution", expectedPackage };
  }
  return { installable: true };
}

export function agentDirectory(dataDir, id) {
  const pkg = agents.get(id);
  if (!pkg) throw new Error("Неизвестный агент");
  return path.join(dataDir,"acp-agents",id,pkg.version);
}

export function agentEntry(dataDir, id) {
  const pkg = agents.get(id);
  // FEAT-20.4. Бинарная поставка распаковывается прямо в папку версии, без node_modules.
  return pkg.kind === "binary"
    ? path.join(agentDirectory(dataDir,id), pkg.entry)
    : path.join(agentDirectory(dataDir,id),"node_modules",pkg.name,pkg.entry);
}

export class AcpRegistry {
  constructor(dataDir, request = fetch) {
    this.file = path.join(dataDir,"acp-registry-cache.json");
    this.request = request;
    this.cache = readJsonStore(this.file, {fallback:() => null, validate:value => value?.version === CACHE_VERSION && Array.isArray(value?.agents)});
  }

  async read(force = false) {
    if (!force && this.cache && Date.now()-this.cache.fetchedAt < 86400000) return this.cache;
    this.pending ??= this.refresh().finally(() => { this.pending = null; });
    return this.pending;
  }

  async refresh() {
    try {
      const headers = this.cache?.etag ? {"If-None-Match":this.cache.etag} : {};
      const res = await this.request(registryUrl,{headers, signal:AbortSignal.timeout(10000)});
      let next;
      if (res.status === 304 && this.cache) next = {...this.cache, fetchedAt:Date.now()};
      else {
        if (!res.ok) throw new Error("registry");
        const raw = await res.json();
        const list = [];
        for (const entry of raw.agents) {
          if (!entry?.distribution || typeof entry.name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(entry.id) || typeof entry.version !== "string") continue;
          // FEAT-20.4. Реестровый id может отличаться от внутреннего ключа
          // (antigravity-acp → antigravity): сопоставляем и по registryId,
          // наружу отдаём внутренний, чтобы установка и статус били в один id.
          const match = [...agents.entries()].find(([key,v]) => key === entry.id || v.registryId === entry.id);
          const pkg = match?.[1];
          // FEAT-20.4 / BUG-510. Для бинарных агентов поставка описана distribution.binary
          // по платформам, для npm — distribution.npx; при недоступности отдаём конкретную причину.
          const avail = classifyInstallability(entry, pkg);
          list.push({id: pkg ? match[0] : entry.id,name:entry.name,description:entry.description,license:entry.license,version:entry.version,...avail});
        }
        next = {version:CACHE_VERSION, agents:list, fetchedAt:Date.now(), etag:res.headers.get("etag"), skipped:raw.agents.length-list.length};
      }
      writeJsonAtomic(this.file,next);
      this.cache=next;
      return next;
    } catch {
      return {...(this.cache ?? {agents:[],skipped:0}), error:"Не удалось обновить каталог ACP"};
    }
  }
}

// FEAT-20.4. Группы подписок добавляются только в ответ текущего администратора.
const agentNames = {antigravity:"Google Antigravity", gemini:"Gemini CLI", "github-copilot-cli":"GitHub Copilot CLI"};
// BUG-501: размер контекстного окна для ACP-моделей (для индикатора контекста в чате).
export function acpContextLimit(agentId, model = null) {
  const explicit = Number(model?.limit?.context ?? model?.contextWindow ?? model?.contextLimit);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const id = String(model?.modelId ?? model?.id ?? "").toLowerCase();
  if (/^gemini\b/.test(id) || id.includes("gemini-") || id.includes("antigravity") || agentId === "antigravity" || agentId === "gemini") return 1_000_000;
  if (/^(?:gpt-5|o3|o4)/.test(id) || id.includes("codex")) return 258_000;
  return 200_000;
}
export function acpProviderCatalog(base, ids, catalogs = {}) {
  const providers=ids.map(id=>{
    const key="acp-"+id;
    const name=agentNames[id] ?? id;
    const entries = catalogs[id]?.availableModels ?? [];
    const imageInput = typeof catalogs[id]?.promptCapabilities?.image === "boolean"
      ? catalogs[id].promptCapabilities.image
      : id === "antigravity";
    const models = Object.fromEntries((entries.length ? entries : [{modelId:key,name}]).map(m =>
      [m.modelId,{id:m.modelId,name:m.name || m.modelId,providerID:key,status:"active",limit:{context:acpContextLimit(id,m)},capabilities:{input:{text:true,image:imageInput}}}]));
    return {id:key,name,models};
  });
  return {...base,all:[...(base.all??[]),...providers],connected:[...(base.connected??[]),...providers.map(p=>p.id)],
    default:{...base.default,...Object.fromEntries(providers.map(p=>[p.id,catalogs[p.id.slice(4)]?.currentModelId || Object.keys(p.models)[0]]))}};
}

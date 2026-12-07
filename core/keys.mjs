// core/keys.mjs — API key 选取 / 创建，必须绑定分组。
// 基准：星驰的分页完整性校验 + 写操作串行，叠加 OmniAI 的真探过滤。
import { httpJson, unwrap, extractList } from "./http.mjs";
import { panelRequest, panelSucceeded } from "./panel.mjs";

export function keyString(record) {
  if (!record || typeof record !== "object") return "";
  return String(record.key ?? record.api_key ?? record.apiKey ?? record.token ?? "").trim();
}
export function keyUsable(record) {
  const k = keyString(record);
  if (!k) return false;
  const status = String(record.status ?? record.state ?? "").toLowerCase();
  if (status && status !== "active" && status !== "enabled" && status !== "normal") return false;
  const exp = record.expires_at ?? record.expired_at ?? null;
  if (exp) {
    const t = Date.parse(exp);
    if (Number.isFinite(t) && t < Date.now()) return false;
  }
  return true;
}
export function isActiveKey(key) {
  const status = String(key?.status ?? "").toLowerCase();
  return status === "" || status === "active" || status === "enabled";
}

export async function listGroups(panelBase, token, ua) {
  try {
    const res = await panelRequest(panelBase, "/groups/available", { token, ua });
    if (!panelSucceeded(res)) return [];
    return extractList(res.data)
      .map((g) => ({
        id: Number(g?.id),
        name: typeof g?.name === "string" ? g.name : "",
        rate: Number(g?.rate_multiplier ?? 1) || 1,
        source: typeof g?.balance_source === "string" ? g.balance_source : "normal",
        maxEffort: typeof g?.max_reasoning_effort === "string" ? g.max_reasoning_effort : "",
      }))
      .filter((g) => Number.isSafeInteger(g.id) && g.id > 0);
  } catch { return []; }
}

export async function resolveGroupId(panelBase, token, ua) {
  const groups = await listGroups(panelBase, token, ua);
  const active = groups.find((g) => true);
  return active ? active.id : 0;
}

// 分页读取全部 key。分页信息不完整时返回 null，调用方不得据此创建或改绑。
export async function listPanelKeys(panelBase, token, ua) {
  const keys = [];
  const ids = new Set();
  const signal = AbortSignal.timeout(15000);
  let size = 100, total, pages;
  try {
    for (let page = 1; ; page++) {
      const res = await panelRequest(panelBase, `/keys?page=${page}&page_size=${size}`, { token, ua, signal });
      if (!panelSucceeded(res)) return null;
      const data = res.data;
      const items = extractList(data, null);
      if (!items || items.some((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return true;
        const group = item.group_id;
        if (group === null) return false;
        if (typeof group !== "number" && typeof group !== "string") return true;
        const gid = Number(group);
        return !Number.isSafeInteger(gid) || gid < 1;
      })) return null;
      if (page === 1) {
        if (data.page === undefined && data.page_size === undefined && data.total === undefined && data.pages === undefined) {
          return items.length < size ? items : null;
        }
        total = data.total; size = data.page_size; pages = data.pages;
        if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(size) || size < 1 ||
            (pages !== Math.ceil(total / size) && !(total === 0 && pages === 1))) return null;
      }
      if (data.page !== page || data.page_size !== size || data.total !== total || data.pages !== pages ||
          items.length !== Math.min(size, total - keys.length)) return null;
      for (const item of items) {
        if (item.id != null) { if (ids.has(item.id)) return null; ids.add(item.id); }
        keys.push(item);
      }
      if (page >= pages) return keys;
    }
  } catch { return null; }
}

const panelKeyWrites = new Map();
export function withPanelKeyWrite(panelBase, run) {
  const scope = `${panelBase}/keys`;
  const previous = panelKeyWrites.get(scope) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(run);
  panelKeyWrites.set(scope, current);
  return current.finally(() => { if (panelKeyWrites.get(scope) === current) panelKeyWrites.delete(scope); });
}

async function createPanelKey(panelBase, token, ua, name, groupId) {
  try {
    const res = await panelRequest(panelBase, "/keys", {
      method: "POST", token, ua, body: { name, group_id: groupId },
    });
    if (panelSucceeded(res) && typeof res.data?.key === "string") return res.data.key;
  } catch {}
  return "";
}

// 单 key 选取（星驰主 key）：已绑分组优先 → 孤儿 magpie key 补分组 → 新建带 group_id。
export function resolvePanelApiKey(panelBase, token, ua) {
  return withPanelKeyWrite(panelBase, async () => {
    const list = await listPanelKeys(panelBase, token, ua);
    if (!list) return "";
    const active = list.filter(isActiveKey);
    const usable = active.find((item) => Number(item.group_id) > 0 && typeof item.key === "string" && item.key);
    if (usable) return usable.key;
    const groupId = await resolveGroupId(panelBase, token, ua);
    if (!groupId || active.some((item) => Number(item.group_id) === groupId)) return "";
    const orphan = active.find((item) => item.group_id == null && item.key && item.name === "magpie");
    if (orphan) {
      const id = Number(orphan.id);
      if (!Number.isSafeInteger(id) || id < 1) return "";
      try {
        const updated = await panelRequest(panelBase, `/keys/${id}`, {
          method: "PUT", token, ua, body: { group_id: groupId },
        });
        if (panelSucceeded(updated) && updated.data) return updated.data?.key ?? orphan.key;
      } catch {}
      return "";
    }
    return createPanelKey(panelBase, token, ua, "magpie", groupId);
  });
}

// 每组一把 key：现成的优先，没有就新建 magpie-g<id>。provision=false 时只读不建。
export async function collectGroupKeys(panelBase, token, ua, primaryKey, provision = false) {
  const groups = await listGroups(panelBase, token, ua);
  const groupKeys = {};
  const keyGroups = Object.create(null);
  const keys = groups.length ? await listPanelKeys(panelBase, token, ua) : null;
  for (const g of keys ? groups : []) {
    if (groupKeys[g.id]) continue;
    const active = keys.filter((item) => Number(item.group_id) === g.id && isActiveKey(item));
    const existing = active.find((item) => item.key && item.key === primaryKey) ??
      active.find((item) => typeof item.key === "string" && item.key);
    let key = existing?.key;
    if (!key && provision && !active.length) {
      key = await createPanelKey(panelBase, token, ua, `magpie-g${g.id}`, g.id);
      if (!key) provision = false;
    }
    if (key) { groupKeys[g.id] = key; keyGroups[key] = g.id; }
  }
  return { groups, groupKeys, keyGroups };
}
export function ensureGroupKeys(panelBase, token, ua, primaryKey) {
  return withPanelKeyWrite(panelBase, () => collectGroupKeys(panelBase, token, ua, primaryKey, true));
}

// OmniAI 单 key 选取：复用任意可用 key，每把真探 /v1/models 过滤 GROUP_DELETED，
// 一把没有才新建 magpie-1。probeModels(key) 由调用方传入，返回 {models}。
export async function ensureOmniKey(panelBase, apiBase, token, probeModels) {
  const r = await httpJson(`${String(panelBase).replace(/\/+$/, "")}/api/v1/keys`, { token });
  if (!r.ok) return { error: r.errText || "读取 key 列表失败" };
  const data = unwrap(r.json);
  const keys = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.keys) ? data.keys : [];
  const candidates = keys.filter(keyUsable);
  if (candidates.length > 0) {
    let chosen = candidates[0];
    for (const record of candidates) {
      const k = keyString(record);
      try {
        const probe = await probeModels(apiBase, k);
        if (probe?.models?.length > 0) { chosen = record; break; }
      } catch {}
    }
    return { key: keyString(chosen), created: false, verified: true, total: keys.length, name: String(chosen.name ?? "") };
  }
  const groups = await listGroups(panelBase, token);
  const usable = groups.filter((g) => true);
  const first = usable[0] ?? groups[0];
  const groupId = first ? first.id : null;
  const body = { name: "magpie-1" };
  if (Number.isFinite(Number(groupId)) && Number(groupId) > 0) body.group_id = Number(groupId);
  const created = await httpJson(`${String(panelBase).replace(/\/+$/, "")}/api/v1/keys`, { method: "POST", token, body });
  if (!created.ok) return { error: created.errText || "创建 key 失败" };
  const cdata = unwrap(created.json) ?? {};
  const key = keyString(cdata) || keyString(cdata?.api_key_record);
  if (!key) return { error: "创建成功但响应里没有 key 字段" };
  try {
    const probe = await probeModels(apiBase, key);
    if (probe?.models?.length > 0) return { key, created: true, verified: true, total: keys.length + 1, name: "magpie-1" };
  } catch {}
  return { key, created: true, verified: false, name: "magpie-1", warning: "已创建 magpie-1，但未能通过 /v1/models 探测，可能需要在面板里给它绑定分组", total: keys.length + 1 };
}

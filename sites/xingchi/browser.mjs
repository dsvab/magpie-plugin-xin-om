// sites/xingchi/browser.mjs — 浏览器登录：独立 profile 的 Chrome/Edge + CDP 读 localStorage。
// 星驰面板登录被 Cloudflare Turnstile 守着，程序化提交会被拒，所以让真人在浏览器里点一下。
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const activeBrowsers = new Set();
process.once("exit", () => { for (const child of activeBrowsers) { try { child.kill("SIGKILL"); } catch {} } });

export function browserArgs(profile, port, url) {
  return [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--disable-default-apps", "--disable-background-mode", "--new-window", url,
  ];
}
export function browserProfileDir(env = process.env, platform = process.platform) {
  if (env.XINGCHI_PROFILE) return env.XINGCHI_PROFILE;
  if (platform === "win32") return join(env.LOCALAPPDATA || env.APPDATA || tmpdir(), "magpie", "xingchi-browser");
  return join(env.XDG_CONFIG_HOME || join(env.HOME || tmpdir(), ".config"), "magpie", "xingchi-browser");
}
export function findBrowser(platform = process.platform, env = process.env) {
  if (env.XINGCHI_BROWSER && existsSync(env.XINGCHI_BROWSER)) return env.XINGCHI_BROWSER;
  const home = env.HOME || "";
  const candidates = platform === "darwin"
    ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")]
    : platform === "win32"
      ? [join(env.PROGRAMFILES || "", "Google/Chrome/Application/chrome.exe"), join(env["PROGRAMFILES(X86)"] || "", "Google/Chrome/Application/chrome.exe"), join(env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"), join(env.PROGRAMFILES || "", "Microsoft/Edge/Application/msedge.exe"), join(env["PROGRAMFILES(X86)"] || "", "Microsoft/Edge/Application/msedge.exe")]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge"];
  return candidates.find((p) => p && existsSync(p)) ?? "";
}
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => { const port = server.address().port; server.close(() => resolve(port)); });
  });
}
export async function cdpTarget(port, targetPrefix) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return null;
    const list = await res.json();
    return list.find((t) => t?.type === "page" && typeof t.url === "string" && t.url.startsWith(targetPrefix) && t.webSocketDebuggerUrl) ?? null;
  } catch { return null; }
}
export function cdpEvaluate(webSocketUrl, expression, timeout = 3000, WebSocketImpl = globalThis.WebSocket) {
  return new Promise((resolve, reject) => {
    let ws;
    try { ws = new WebSocketImpl(webSocketUrl); } catch (e) { reject(e); return; }
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("CDP timed out")); }, timeout);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    ws.onerror = () => { clearTimeout(timer); reject(new Error("CDP connection failed")); };
    ws.onmessage = (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.id !== 1) return;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (message.error) { reject(new Error(message.error.message || "CDP evaluation failed")); return; }
      if (message.result?.exceptionDetails) {
        const d = message.result.exceptionDetails;
        reject(Object.assign(new Error(String(d.exception?.description || d.exception?.value || d.text || "CDP evaluation failed")), { fatal: true }));
        return;
      }
      resolve(message.result?.result?.value);
    };
  });
}
export function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => { const t = setTimeout(resolve, timeoutMs); child.once("exit", () => { clearTimeout(t); resolve(); }); });
}
export async function waitForBrowserSession(evaluate, timeoutMs, { isActive = () => true, pollMs = 750, fatalGraceMs = 4000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastFatalText = "", fatalSince = 0;
  while (Date.now() < deadline && isActive()) {
    try {
      const value = await evaluate('({access: localStorage.getItem("auth_token"), refresh: localStorage.getItem("refresh_token"), user: localStorage.getItem("auth_user"), expiresAt: localStorage.getItem("token_expires_at")})');
      const access = typeof value?.access === "string" ? value.access.trim() : "";
      if (access) {
        let email;
        try { email = value?.user ? JSON.parse(String(value.user))?.email : undefined; } catch {}
        const expiresAt = Number(value?.expiresAt);
        return { accessToken: access, refreshToken: typeof value?.refresh === "string" ? value.refresh.trim() : "", email: typeof email === "string" ? email : undefined, expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0 };
      }
      lastFatalText = ""; fatalSince = 0;
    } catch (error) {
      if (error?.fatal) {
        const text = String(error.message ?? error);
        const now = Date.now();
        if (text !== lastFatalText) { lastFatalText = text; fatalSince = now; }
        else if (now - fatalSince >= fatalGraceMs) throw error;
      }
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  if (lastFatalText) throw new Error(lastFatalText);
  return null;
}
export async function openBrowserSession(url, { targetPrefix = "https://xingchiapi.com/", profileDir: profileRoot = browserProfileDir() } = {}) {
  const browser = findBrowser();
  if (!browser) throw new Error("Chrome or Edge was not found; set XINGCHI_BROWSER or use the token sign-in");
  const port = await freePort();
  mkdirSync(profileRoot, { recursive: true, mode: 0o700 });
  const profileDir = mkdtempSync(join(profileRoot, "login-"));
  try { chmodSync(profileDir, 0o700); } catch {}
  const child = spawn(browser, browserArgs(profileDir, port, url), { stdio: "ignore", detached: false });
  activeBrowsers.add(child);
  let closed = false, exited = false, spawnError = "";
  child.once("error", (e) => { spawnError = String(e?.message ?? e); exited = true; });
  child.once("exit", () => { exited = true; });
  let closing = null;
  const session = {
    profilePath: profileDir,
    close,
    async evaluate(expression) {
      const target = await cdpTarget(port, targetPrefix);
      if (!target?.webSocketDebuggerUrl) return null;
      return cdpEvaluate(target.webSocketDebuggerUrl, expression);
    },
    async session(timeoutMs) {
      const found = await waitForBrowserSession((expr) => session.evaluate(expr), timeoutMs, { isActive: () => !closed && !exited });
      if (spawnError) throw new Error(`Chrome failed to start: ${spawnError}`);
      return found;
    },
  };
  function close() {
    if (closing) return closing;
    closed = true;
    closing = (async () => {
      activeBrowsers.delete(child);
      if (child.exitCode === null && child.signalCode !== null) {
        if (process.platform === "win32" && child.pid) { try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", detached: false }); } catch {} }
        try { child.kill("SIGTERM"); } catch {}
        await waitForExit(child, 2000);
      }
      if (child.exitCode === null && child.signalCode !== null) { try { child.kill("SIGKILL"); } catch {} await waitForExit(child, 1000); }
      try { await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
    })();
    return closing;
  }
  return session;
}

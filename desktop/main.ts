// Trivio — macOS desktop shell (Electron main process)
//
// A thin native wrapper around the Next.js web app. The main process either
// boots the bundled Next.js "standalone" server on a private loopback port
// (local mode), loads the `next dev` server (dev mode), or loads an
// already-hosted web URL (remote / thin-client mode). The UI itself is
// unchanged — we only add a native window, menu bar, document-style
// behaviour, and an installable .app/.dmg.
//
// A packaged Electron app ships no standalone `node` binary, so when we need
// to run the bundled server.js we launch the Electron executable itself with
// ELECTRON_RUN_AS_NODE=1, which makes it behave as a plain Node runtime.
//
// Run modes (env DESKTOP_MODE, default "auto"):
//   dev    load http://127.0.0.1:3000          (pair with `next dev`)
//   local  boot the assembled server dir on a free port, then load it
//   remote load ELECTRON_REMOTE_URL / TARGET_URL — no local server
//   auto   local if an assembled server dir exists, else dev

import {
  app,
  BrowserWindow,
  Menu,
  shell,
  dialog,
  ipcMain,
  protocol,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
} from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import {
  decideDatabaseMode,
  resolveHiddenNodeExecPath,
  startEmbeddedDatabase,
  stopDatabaseProcess,
  type DatabaseHandle,
} from "./embedded/embedded-db";
import { createBackupService, registerBackupIpc } from "./backup/wire";
import type { BackupService } from "./backup/backup-service";
import { moveLegacyAttachments } from "./storage-dir";
import { terminateChild, terminateChildAndWait } from "./stop-child";
import { isAllowedExternalUrl } from "./external-url";
import {
  buildLayout,
  runSetup,
  getStatus,
  pullModel,
  probeServer,
  isModelPulled,
  isSetupComplete,
  waitForPort,
  stopOllama,
  ollamaPort,
  ollamaModelName,
  ollamaServerUrl,
  type OllamaHandle,
  type OllamaStatus,
  type OllamaProgress,
} from "./embedded/ollama";


// ── Ollama (local AI) engine ──────────────────────────────────────────────────
// The AI chat talks to a local Ollama server running a Gemma model. The shell
// looks after it: it uses one that is already running, else starts an installed
// Ollama (the user's own, or one it downloaded earlier), and Settings can
// download and set one up. The embedded app server is pointed at it through
// OLLAMA_HOST / OLLAMA_MODEL (applyOllamaToServerEnv).
let ollamaHandleRef: { handle: OllamaHandle | null } = { handle: null };
let ollamaLayout = null as ReturnType<typeof buildLayout> | null;
let ollamaEnv: NodeJS.ProcessEnv = { ...process.env };
let ollamaSetupInProgress = false;
let ollamaChild: ReturnType<typeof spawn> | null = null; // a server WE started from a system install

function getOllamaLayout() {
  if (!ollamaLayout) ollamaLayout = buildLayout(process.env, app.getPath("userData"));
  return ollamaLayout;
}

function broadcastOllamaProgress(p: OllamaProgress): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send("ollama:progress", p);
  }
}

function broadcastOllamaStatus(s: OllamaStatus): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send("ollama:status-change", s);
  }
}

// Point the embedded Next.js server at the local Ollama. Must run before the
// server child spawns. An explicit AI_PROVIDER / OLLAMA_* the user set wins.
function applyOllamaToServerEnv(env: NodeJS.ProcessEnv): void {
  ollamaEnv = env;
  const port = ollamaPort(env);
  if (!env.AI_PROVIDER) env.AI_PROVIDER = "ollama";
  if (!env.OLLAMA_HOST) env.OLLAMA_HOST = ollamaServerUrl("127.0.0.1", port);
  if (!env.OLLAMA_PORT) env.OLLAMA_PORT = String(port);
  if (!env.OLLAMA_MODEL) env.OLLAMA_MODEL = ollamaModelName(env);
}

// Where an Ollama installed outside the app usually lives.
function systemOllamaBinary(): string | null {
  const candidates =
    process.platform === "darwin"
      ? [
          "/opt/homebrew/bin/ollama",
          "/usr/local/bin/ollama",
          "/Applications/Ollama.app/Contents/Resources/ollama",
        ]
      : process.platform === "win32"
        ? [join(process.env.LOCALAPPDATA ?? "", "Programs", "Ollama", "ollama.exe")]
        : ["/usr/local/bin/ollama", "/usr/bin/ollama"];
  return candidates.find((c) => existsSync(c)) ?? null;
}

// Where is the engine at right now? A server that answers counts as installed
// even when it isn't the copy we manage (the user's own Ollama).
async function ollamaStatusNow(): Promise<OllamaStatus> {
  const env = ollamaEnv;
  const port = ollamaPort(env);
  const model = ollamaModelName(env);
  const probe = await probeServer("127.0.0.1", port, undefined, 2000);
  if (probe) {
    const modelAvailable = isModelPulled(probe.models, model);
    const layout = getOllamaLayout();
    return {
      binaryInstalled: true,
      serverRunning: true,
      modelAvailable,
      models: probe.models,
      model,
      version: probe.version,
      home: layout.home,
      bin: layout.bin,
      port,
      ready: isSetupComplete({ binaryInstalled: true, serverRunning: true, modelAvailable }),
    };
  }
  const st = await getStatus({ layout: getOllamaLayout(), env });
  return { ...st, binaryInstalled: st.binaryInstalled || systemOllamaBinary() !== null };
}

// On launch: if nothing answers but an Ollama is installed, start it (and pull
// the model when missing). Never downloads on its own; Settings does that.
async function ensureOllamaRunning(): Promise<void> {
  try {
    const env = ollamaEnv;
    const port = ollamaPort(env);
    let status = await ollamaStatusNow();
    if (!status.serverRunning) {
      const bin = existsSync(getOllamaLayout().bin) ? getOllamaLayout().bin : systemOllamaBinary();
      if (!bin) {
        console.log("[ollama] no Ollama installed — Settings → AI Assistant can set one up");
        broadcastOllamaStatus(status);
        return;
      }
      console.log(`[ollama] starting ${bin}`);
      const child = spawn(bin, ["serve"], {
        env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}` },
        stdio: "ignore",
      });
      child.on("error", (e) => console.error("[ollama] could not start:", e));
      child.on("exit", () => {
        if (ollamaChild === child) ollamaChild = null;
      });
      ollamaChild = child;
      await waitForPort("127.0.0.1", port, 30000);
      status = await ollamaStatusNow();
    }
    broadcastOllamaStatus(status);
  } catch (err) {
    console.error("[ollama] ensure failed:", err);
  }
}

async function triggerOllamaSetup(): Promise<OllamaStatus> {
  if (ollamaSetupInProgress) return ollamaStatusNow();
  ollamaSetupInProgress = true;
  try {
    await runSetup(
      {
        layout: getOllamaLayout(),
        env: ollamaEnv,
        onProgress: broadcastOllamaProgress,
        log: (m) => console.log(m),
      },
      ollamaHandleRef
    );
    const status = await ollamaStatusNow();
    broadcastOllamaStatus(status);
    return status;
  } finally {
    ollamaSetupInProgress = false;
  }
}

function registerOllamaIpc(): void {
  const guard = <T,>(fn: () => Promise<T>) => async () => {
    try {
      return await fn();
    } catch (err) {
      console.error("[ollama] ipc error:", err);
      broadcastOllamaProgress({ phase: "error", message: err instanceof Error ? err.message : String(err) });
      return ollamaStatusNow();
    }
  };
  ipcMain.handle("ollama:status", guard(ollamaStatusNow));
  ipcMain.handle("ollama:setup", guard(triggerOllamaSetup));
  ipcMain.handle("ollama:install", guard(triggerOllamaSetup));
  ipcMain.handle("ollama:start", guard(async () => {
    await ensureOllamaRunning();
    return ollamaStatusNow();
  }));
  ipcMain.handle("ollama:pull", guard(async () => {
    await ensureOllamaRunning();
    const bin = existsSync(getOllamaLayout().bin) ? getOllamaLayout().bin : systemOllamaBinary();
    if (bin) {
      await pullModel({
        binPath: bin,
        home: getOllamaLayout().home,
        model: ollamaModelName(ollamaEnv),
        env: { ...process.env },
        onProgress: broadcastOllamaProgress,
      });
    }
    const status = await ollamaStatusNow();
    broadcastOllamaStatus(status);
    return status;
  }));
  ipcMain.handle("ollama:stop", guard(async () => {
    // Only a server this app started; never someone else's Ollama.
    await stopOllama(ollamaChild);
    ollamaChild = null;
    await ollamaHandleRef.handle?.stop();
    ollamaHandleRef.handle = null;
    const status = await ollamaStatusNow();
    broadcastOllamaStatus(status);
    return status;
  }));
}

// Register the trivio:// deep-link scheme as a privileged/standard scheme so the
// renderer can link to it and the OS routes trivio:// URLs to this app. Must run
// before app.whenReady().
protocol.registerSchemesAsPrivileged([
  {
    scheme: "trivio-pf",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// ── Paths & mode ─────────────────────────────────────────────────────────────

type Mode = "dev" | "local" | "remote" | "auto";

function resolveMode(): Mode {
  return (process.env.DESKTOP_MODE || "auto").toLowerCase() as Mode;
}

// Directory that holds the Next.js build. In dev it is the project root
// (compiled main lives in desktop/dist, so two levels up); when packaged it is
// the electron-builder resources dir.
function appRoot(): string {
  if (process.env.APP_DIR) return process.env.APP_DIR;
  if (app.isPackaged) return process.resourcesPath;
  return resolve(__dirname, "..", "..");
}

// Where the assembled runnable server lives (server.js + static/ + public/).
function serverDir(): string {
  if (process.env.APP_SERVER_DIR) return process.env.APP_SERVER_DIR;
  // Assembled by electron-builder into the app's resources, or by our assemble
  // step into desktop/dist-server for local runs.
  if (app.isPackaged) return join(process.resourcesPath, "app-server");
  return join(appRoot(), "desktop", "dist-server");
}

// ── Local server lifecycle ───────────────────────────────────────────────────

let server: ChildProcess | null = null;
let dbHandle: DatabaseHandle | null = null;
// How the app server was launched, so a restore can stop and relaunch it on
// the same port (the window keeps its URL).
interface AppServerLaunch {
  cmd: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  url: string;
}
let appServerLaunch: AppServerLaunch | null = null;
// Origin of the app the main window shows; backup IPC answers only this origin.
let appOrigin: string | null = null;
let backupService: BackupService | null = null;

function getFreePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.once("error", rej);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => res(typeof addr === "object" && addr ? addr.port : 0));
    });
  });
}

// Poll the app's health route until the server answers.
// With `child`, gives up as soon as that process has exited instead of waiting out the timeout.
async function waitForServer(url: string, timeoutMs = 60000, child?: ChildProcess | null): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (child && (child.exitCode != null || child.signalCode != null)) {
      throw new Error(`The app server exited before it was ready (code ${child.exitCode ?? child.signalCode})`);
    }
    try {
      const res = await fetch(`${url}/api/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res && res.ok) return;
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for the app server at ${url}`);
}

// Load the user's env so the embedded server has DB/Redis/AI credentials.
// Later sources win over earlier: TRIVIO_ENV_FILE → ~/.trivio/.env → the
// server dir → the app root. The real process env always wins for PORT/HOSTNAME.
function buildServerEnv(base: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };

  // First-run onboarding: seed ~/.trivio/.env from the bundled template so the
  // user has a file to fill in. Real credentials stay in the user home dir,
  // never inside the signed app bundle (assemble-server ships only .env.example).
  const userEnv = join(homedir(), ".trivio", ".env");
  if (
    !process.env.TRIVIO_ENV_FILE &&
    !existsSync(userEnv) &&
    existsSync(join(base, ".env.example"))
  ) {
    try {
      mkdirSync(join(homedir(), ".trivio"), { recursive: true });
      writeFileSync(userEnv, readFileSync(join(base, ".env.example"), "utf8"));
      console.log("[desktop] seeded ~/.trivio/.env from template — fill in your credentials");
    } catch (err) {
      console.warn("[desktop] could not seed ~/.trivio/.env:", err);
    }
  }

  const paths = [
    process.env.TRIVIO_ENV_FILE,
    join(homedir(), ".trivio", ".env"),
    join(base, ".env"),
    join(appRoot(), ".env"),
  ];
  for (const p of paths) {
    if (!p || !existsSync(p)) continue;
    let raw: string;
    try {
      raw = readFileSync(p, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const [, key, unquoted] = m;
      // Preserve explicit shell overrides for everything except the two we
      // deliberately re-point (PORT/HOSTNAME) below.
      if (key in env && key !== "PORT" && key !== "HOSTNAME") continue;
      let value = unquoted.trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      env[key] = value;
    }
    console.log(`[desktop] loaded env from ${p}`);
  }
  return env as NodeJS.ProcessEnv;
}

// Boot the assembled Next.js standalone server on a private loopback port and
// point NextAuth at it so session callbacks validate correctly.
async function startLocalServer(): Promise<string> {
  const dir = serverDir();
  const serverJs = join(dir, "server.js");
  if (!existsSync(serverJs)) {
    throw new Error(
      `Embedded server not found at ${serverJs}.\n` +
        "Run `npm run build:server` (assembles desktop/dist-server) or " +
        "`npm run build:desktop`, or use DESKTOP_MODE=dev / DESKTOP_MODE=remote."
    );
  }

  const port = await getFreePort();
  const env = buildServerEnv(dir);
  Object.assign(env, {
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
    NEXTAUTH_URL: `http://127.0.0.1:${port}`,
    AUTH_TRUST_HOST: "true",
    // Server-side flag: this instance is bound to loopback only and never
    // reachable off-machine, so IP-based rate limiting has no abuse surface
    // to defend and would otherwise lock every real user out of their own
    // single-tenant install after a handful of retries (all share 127.0.0.1).
    // See server/middleware/rateLimit.ts.
    TRIVIO_DESKTOP_EMBEDDED: "true",
    // The desktop app is a single-tenant local install with no guarantee an
    // email provider (Resend) is configured, so the verification round-trip
    // would leave users permanently unable to sign in. See server/routers/auth.ts.
    SKIP_EMAIL_VERIFICATION: "true",
  });

  // Point the server at the local Ollama engine (see applyOllamaToServerEnv).
  applyOllamaToServerEnv(env);

  // Voice input (server/services/voice.service.ts): the bundled whisper.cpp
  // engine, and where its speech model is downloaded (survives app updates).
  if (!env.WHISPER_BIN) {
    const exe = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
    env.WHISPER_BIN = app.isPackaged
      ? join(process.resourcesPath, "whisper", "bin", exe)
      : join(appRoot(), "desktop", "whisper", "bin", exe);
  }
  if (!env.WHISPER_HOME) env.WHISPER_HOME = join(app.getPath("userData"), "whisper");

  // Uploads live in the per-user data folder, not the replaced-on-update app
  // bundle (lib/storage.ts). Carry over anything an older version left behind.
  if (!env.TRIVIO_STORAGE_DIR) env.TRIVIO_STORAGE_DIR = join(app.getPath("userData"), "storage");
  try {
    const moved = await moveLegacyAttachments(
      join(dir, "storage", "attachments"),
      join(env.TRIVIO_STORAGE_DIR, "attachments"),
    );
    if (moved) console.log(`[desktop] moved ${moved} attachment(s) out of the app bundle`);
  } catch (err) {
    console.error("[desktop] could not move legacy attachments:", err);
  }

  // ── Database ──────────────────────────────────────────────────────────────
  // By default the desktop app owns its OWN embedded Postgres inside the user's
  // data dir (see desktop/embedded/embedded-db.ts) — no external server, no
  // docker container. Embedded is the DEFAULT: a bare DATABASE_URL (e.g. the one
  // in the shared .env.example) does NOT bypass it. An external database is
  // selected only via TRIVIO_DATABASE_MODE=external or TRIVIO_DATABASE_URL
  // (a hosted SaaS instance, a dev box, CI) — then no engine is started and the
  // same server code runs unchanged everywhere.
  const dbMode = decideDatabaseMode(env);
  if (dbMode === "embedded") {
    const ignoredExternalUrl = env.DATABASE_URL;
    const db = await startEmbeddedDatabase({
      env,
      userDataDir: app.getPath("userData"),
      resourcesDir: app.isPackaged ? process.resourcesPath : join(appRoot(), "desktop", "embedded"),
      serverDir: dir,
      isPackaged: app.isPackaged,
    });
    dbHandle = db;
    env.DATABASE_URL = db.url;
    env.TRIVIO_DATABASE_URL = db.url;
    console.log(`[desktop] using built-in embedded Postgres at ${db.dataDir} (${db.url})`);
    if (ignoredExternalUrl) {
      console.log(
        `[desktop] note: a bare DATABASE_URL ("${ignoredExternalUrl}") was ignored — the built-in ` +
          `engine is the default. Set TRIVIO_DATABASE_MODE=external (or TRIVIO_DATABASE_URL) to use it.`
      );
    }
  } else {
    console.log("[desktop] using external DATABASE_URL from environment");
  }

  // A packaged Electron app ships no standalone `node` binary, so we launch an
  // Electron executable as a Node runtime (ELECTRON_RUN_AS_NODE) to host
  // server.js. In dev we use whatever `node` the dev loop is using. See
  // resolveHiddenNodeExecPath in embedded-db.ts for why this must not be
  // process.execPath on a packaged macOS build (it would give the child its
  // own generic-icon Dock tile alongside the real app icon).
  const execArgv = [serverJs];
  const cmd = app.isPackaged
    ? resolveHiddenNodeExecPath(true, process.resourcesPath)
    : "node";
  const childEnv: NodeJS.ProcessEnv = { ...env };
  if (app.isPackaged) childEnv.ELECTRON_RUN_AS_NODE = "1";
  // Silence the noisy "localStorage not available" ExperimentalWarning from the
  // embedded server. This must go through NODE_OPTIONS: a Node runtime flag placed
  // after the script path (e.g. `[serverJs, "--no-warnings=..."]`) is ignored by
  // Node and merely becomes an argv entry the server never reads.
  childEnv.NODE_OPTIONS = [childEnv.NODE_OPTIONS, "--no-warnings=ExperimentalWarning"]
    .filter(Boolean)
    .join(" ");

  const url = `http://127.0.0.1:${port}`;
  appServerLaunch = { cmd, args: execArgv, cwd: dir, env: childEnv, url };
  await spawnAppServer(appServerLaunch);

  // Google Drive backup needs the embedded engine's tools and credentials.
  if (dbHandle?.config) {
    try {
      backupService = await createBackupService({
        userData: app.getPath("userData"),
        attachmentsDir: join(env.TRIVIO_STORAGE_DIR!, "attachments"),
        db: dbHandle,
        server: { stop: stopServerAndWait, start: restartAppServer },
        onProgress: (p) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("backup:progress", p);
        },
      });
      backupService.startSchedule();
    } catch (err) {
      console.error("[desktop] backup unavailable:", err);
    }
  }
  return url;
}

async function spawnAppServer(launch: AppServerLaunch): Promise<void> {
  console.log(`[desktop] starting app server: ${launch.cmd} ${launch.args.join(" ")} @${launch.url}`);
  const child = spawn(launch.cmd, launch.args, {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  server = child;
  child.stdout?.on("data", (d: Buffer) => {
    const s = String(d).trimEnd();
    if (s) console.log(`[next] ${s}`);
  });
  child.stderr?.on("data", (d: Buffer) => {
    const s = String(d).trimEnd();
    if (s) console.error(`[next:err] ${s}`);
  });
  child.on("error", (err) => console.error("[desktop] app server process error:", err));
  child.on("exit", (code) => {
    console.log(`[desktop] app server exited code=${code ?? 0}`);
    if (server === child) server = null;
  });
  await waitForServer(launch.url, 60000, child);
  console.log(`[desktop] app server ready at ${launch.url}`);
}

// After a restore: bring the swapped-in database up to this app's schema, start
// the server again on the same port, and show the login page. signOut clears
// the session cookie, which belongs to the replaced database's user.
async function restartAppServer(opts: { signOut: boolean }): Promise<void> {
  if (!appServerLaunch) throw new Error("app server was never started");
  await dbHandle?.migrate?.();
  await spawnAppServer(appServerLaunch);
  // The server is up; what follows is cosmetic and must not make start() fail.
  const win = mainWindow;
  if (opts.signOut && win && !win.isDestroyed()) {
    try {
      await win.webContents.session.clearStorageData({
        origin: new URL(appServerLaunch.url).origin,
        storages: ["cookies"],
      });
      await win.loadURL(`${appServerLaunch.url}/login`);
    } catch (err) {
      console.error("[desktop] could not show the login page after restore:", err);
    }
  }
}

function stopServer(): void {
  if (server && !server.killed) {
    console.log("[desktop] stopping embedded app server");
    const child = server;
    server = null;
    terminateChild(child);
  }
}

// Stop the app server and resolve once the process has actually exited, so
// its database connections are gone (a restore renames the database next).
async function stopServerAndWait(): Promise<void> {
  const child = server;
  if (!child) return;
  console.log("[desktop] stopping embedded app server");
  server = null;
  await terminateChildAndWait(child);
}

// ── Window ───────────────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null;

function createWindow(): BrowserWindow {
  // Native macOS chrome (traffic lights inset over the app's own top bar,
  // which has safe top padding so they never overlap content). On Windows/
  // Linux we use the platform's standard window frame instead.
  const isMac = platform() === "darwin";
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 720,
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: 18, y: 16 },
        }
      : {}),
    backgroundColor: "#0b0d10",
    show: false,
    title: "Trivio",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload uses a small amount of node via contextBridge
    },
  });

  // Reveal only after first paint to avoid a white flash.
  win.once("ready-to-show", () => {
    win.show();
    // Flush a deep link that arrived before the window was ready (a cold-start
    // trivio:// launch), then run the optional update check.
    flushPendingDeepLink();
    void runUpdateCheck();
  });

  // With the title bar hidden, macOS lets the window be dragged only by page
  // areas marked `app-region: drag` — without one it can't be moved at all.
  // Show the layout's strip across the top as the drag handle (the page never
  // sees it on the web). It swallows mouse events, so controls opt out; it
  // comes first in the body, so later elements' no-drag carves holes in it.
  if (isMac) {
    win.webContents.on("dom-ready", () => {
      void win.webContents.insertCSS(`
        .desktop-drag-strip {
          display: block !important; position: fixed; top: 0; left: 0; right: 0;
          height: 32px; z-index: 2147483647; pointer-events: none;
          -webkit-app-region: drag;
        }
        /* The traffic lights sit at the top left: keep the brand and menu button clear of them.
           The narrow layout appears when the window is zoomed in. */
        .app-sidebar { padding-top: 46px !important; }
        .app-mobile-header { padding-left: 88px !important; }
        a, button, input, select, textarea, label, summary, [contenteditable="true"],
        [role="button"], [role="link"], [role="tab"], [role="switch"], [role="radio"],
        [role="checkbox"], [role="menuitem"], [role="option"], [role="combobox"],
        [role="dialog"], [role="menu"], [role="listbox"] {
          -webkit-app-region: no-drag;
        }
      `);
    });
  }

  // Open external http(s) links in the user's default browser, not in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !/^(http:\/\/127\.0\.0\.1|http:\/\/localhost)/.test(url)) {
      void shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    const external =
      /^https?:\/\//i.test(url) && !/^(http:\/\/127\.0\.0\.1|http:\/\/localhost)/.test(url);
    if (external) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });

  mainWindow = win;
  return win;
}

// ── IPC bridge (from preload) ────────────────────────────────────────────────

function registerIpc(): void {
  ipcMain.handle("shell:openExternal", (_e, url: string) => {
    if (isAllowedExternalUrl(url)) return shell.openExternal(url);
    return undefined;
  });
  ipcMain.handle("shell:openItem", (_e, path: string) => shell.openPath(path));
  ipcMain.handle("dialog:showMessageBox", (event, opts) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return dialog.showMessageBox(win ?? (undefined as unknown as BrowserWindow), opts);
  });
  // In-app navigation / deep-link from the renderer bridge.
  ipcMain.on("window:navigate", (_e, target: string) => {
    const url = target.startsWith("http")
      ? target
      : `${chosenUrlForNav()}${target.startsWith("/") ? target : "/" + target}`;
    mainWindow?.webContents.loadURL(url);
  });
}

function chosenUrlForNav(): string {
  return mainWindow?.webContents.getURL() || "http://127.0.0.1:3000";
}

// ── Deep links (trivio://) & auto-updater ──────────────────────────────────

// A trivio:// URL (e.g. trivio://settings/security, trivio://update) asks the
// in-app web layer to navigate to a route. On macOS it arrives via `open-url`;
// on Windows/Linux it arrives in the second-instance argv. We forward it to the
// live renderer on the `deep-link` channel; if no window is up yet (a cold-start
// trivio:// launch) we queue it and flush once the window loads.
const DEEP_LINK_SCHEME = "trivio-pf";
let pendingDeepLinkRaw: string | null = null;

function parseDeepLink(raw: string): { path: string; query: string } {
  const withoutScheme = raw.replace(new RegExp(`^${DEEP_LINK_SCHEME}://`, "i"), "");
  const [pathPart, queryPart] = withoutScheme.split("?", 2);
  const path = pathPart.startsWith("/") ? pathPart : `/${pathPart || ""}`;
  return { path, query: queryPart ? `?${queryPart}` : "" };
}

function sendDeepLink(raw: string): void {
  const { path, query } = parseDeepLink(raw);
  mainWindow?.webContents.send("deep-link", { raw, path, query });
}

function dispatchDeepLink(raw: string): void {
  console.log(`[desktop] deep link -> ${raw}`);
  if (!mainWindow || !mainWindow.isVisible()) {
    pendingDeepLinkRaw = raw;
    return;
  }
  sendDeepLink(raw);
}

function flushPendingDeepLink(): void {
  if (!pendingDeepLinkRaw) return;
  const raw = pendingDeepLinkRaw;
  pendingDeepLinkRaw = null;
  sendDeepLink(raw);
}

// Auto-updater. electron-updater reads the feed from the app-update.yml that
// electron-builder writes into Resources/ (generic provider). Point it at a
// hosted feed by setting UPDATE_FEED_URL at build/run time. Checks only run in a
// packaged build and only when a feed is configured, so an unsigned / dev build
// never hits the network.
//
// Loaded lazily and guarded so the shell still boots if the updater package is
// unavailable at runtime.
interface MinimalUpdater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  setFeedURL(url: string): void;
  checkForUpdates(): Promise<{ updateInfo: { version: string } } | null>;
  on(event: string, cb: (...args: unknown[]) => void): void;
  quitAndInstall(): void;
}

function getUpdater(): MinimalUpdater | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { autoUpdater } = require("electron-updater") as { autoUpdater: MinimalUpdater };
    return autoUpdater;
  } catch (err) {
    console.warn("[desktop] electron-updater unavailable — updates disabled:", err);
    return null;
  }
}

// Parent the native dialog on the main window when it exists, otherwise show it
// parent-less. Electron accepts both the parented and options-only overload;
// the helper keeps the call sites type-correct when the window has closed.
function showDialog(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  return mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options);
}

function updaterFeedConfigured(): boolean {
  return (
    Boolean(process.env.UPDATE_FEED_URL) ||
    existsSync(join(process.resourcesPath, "app-update.yml"))
  );
}

function runUpdateCheck(): void {
  if (!app.isPackaged) {
    void showDialog({
      type: "info",
      title: "Trivio",
      message: "Updates are only checked in the installed app.",
      buttons: ["OK"],
    });
    return;
  }
  const updater = getUpdater();
  if (!updater) return;
  if (!updaterFeedConfigured()) {
    console.log("[desktop] no update feed configured — skipping check");
    return;
  }
  if (process.env.UPDATE_FEED_URL) updater.setFeedURL(process.env.UPDATE_FEED_URL);
  void updater
    .checkForUpdates()
    .then((res) => {
      const v = res?.updateInfo?.version;
      if (v && v !== app.getVersion()) console.log(`[desktop] update available: ${v}`);
      else console.log("[desktop] already on the latest version");
    })
    .catch((err) => console.warn("[desktop] update check failed:", err));
}

function setupUpdater(): void {
  if (!app.isPackaged) return;
  const updater = getUpdater();
  if (!updater) return;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on("update-downloaded", (info) => {
    const version = (info as { version?: string })?.version;
    void showDialog({
      type: "info",
      title: "Trivio",
      message: `A new version${version ? ` (${version})` : ""} of Trivio is ready.`,
      detail: "Restart the app to finish the update.",
      buttons: ["Restart", "Later"],
      defaultId: 0,
      cancelId: 1,
    }).then(({ response }) => {
      if (response === 0) updater.quitAndInstall();
    });
  });
  updater.on("error", (err) => console.warn("[desktop] auto-updater error:", err));
}

// ── Native menu ──────────────────────────────────────────────────────────────

function buildMenu(): void {
  // macOS keeps its standard app-name menu (About / Services / Hide / Quit);
  // Windows + Linux get a conventional File / Edit / View / Window bar.
  const template = process.platform === "darwin" ? macMenuTemplate() : nonMacMenuTemplate();
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// macOS: the standard app-name menu (About / Services / Hide / Quit) plus the
// usual Edit / View / Window role menus.
function macMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: "Open in Browser",
          accelerator: "CmdOrCtrl+Shift+B",
          click: () => {
            const url = mainWindow?.webContents.getURL();
            if (url) void shell.openExternal(url);
          },
        },
        {
          label: "Check for Updates…",
          click: () => runUpdateCheck(),
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [{ role: "close" }],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        {
          label: "Developer Tools",
          accelerator: "Ctrl+Shift+I",
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
    },
  ];
}

// Windows / Linux: a conventional top menu bar using only cross-platform
// Electron roles (no macOS-only roles such as services / hide / front).
function nonMacMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    {
      label: "File",
      submenu: [
        {
          label: "Open in Browser",
          accelerator: "Ctrl+Shift+B",
          click: () => {
            const url = mainWindow?.webContents.getURL();
            if (url) void shell.openExternal(url);
          },
        },
        {
          label: "Check for Updates…",
          click: () => runUpdateCheck(),
        },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        {
          label: "Developer Tools",
          accelerator: "Ctrl+Shift+I",
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "close" }],
    },
  ];
}

// ── App lifecycle ────────────────────────────────────────────────────────────

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    // On Windows/Linux a trivio:// URL is delivered as an argv entry here.
    const link = argv.find((a) => a.startsWith(`${DEEP_LINK_SCHEME}://`));
    if (link) dispatchDeepLink(link);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // macOS routes a trivio:// URL here while the app is already running.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    dispatchDeepLink(url);
  });

  app.whenReady().then(async () => {
    buildMenu();
    registerIpc();
    registerBackupIpc(() => backupService, () => appOrigin);
    registerOllamaIpc();
    setupUpdater();

    const mode = resolveMode();
    const assembledExists = existsSync(join(serverDir(), "server.js"));
    const runMode: Mode =
      mode === "dev"
        ? "dev"
        : mode === "remote"
          ? "remote"
          : mode === "local"
            ? "local"
            : assembledExists
              ? "local"
              : "dev";

    if (runMode === "remote" && !process.env.ELECTRON_REMOTE_URL && !process.env.TARGET_URL) {
      dialog.showErrorBox(
        "Trivio",
        "DESKTOP_MODE=remote requires ELECTRON_REMOTE_URL (or TARGET_URL) to be set.\n\n" +
          "There is no default remote server — set one of those env vars, or run in the default (embedded/local) mode."
      );
      app.quit();
      return;
    }

    let url = runMode === "remote" ? (process.env.ELECTRON_REMOTE_URL || process.env.TARGET_URL)! : devUrl();

    if (runMode === "local") {
      try {
        url = await startLocalServer();
      } catch (err) {
        console.error("[desktop] embedded server failed:", err);
        dialog.showErrorBox(
          "Trivio",
          `Could not start the embedded app server.

${err instanceof Error ? err.message : String(err)}

You can also run Trivio in thin-client mode by setting DESKTOP_MODE=remote.`
        );
        app.quit();
        return;
      }
    }

    appOrigin = new URL(url).origin;
    const win = createWindow();
    win
      .loadURL(url)
      .catch((e) => dialog.showErrorBox("Trivio", `Failed to load ${url}:\n${String(e)}`));

    // Make sure the local AI engine is up (in the background; the app doesn't wait).
    void ensureOllamaRunning();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else mainWindow?.focus();
    });
  });
}

// Gracefully stop the embedded server AND the embedded Postgres engine on
// every quit path, so the app never leaves a database process behind.
async function stopAll(): Promise<void> {
  backupService?.stopSchedule();
  // Only servers this app started (a system Ollama someone else runs is left alone).
  void stopOllama(ollamaChild);
  ollamaChild = null;
  void ollamaHandleRef.handle?.stop();
  ollamaHandleRef.handle = null;
  stopServer();
  await stopDatabase();
}

// Tear down the embedded engine if one is running. Idempotent; never throws.
async function stopDatabase(): Promise<void> {
  if (!dbHandle) return;
  const handle = dbHandle;
  dbHandle = null;
  try {
    await handle.stop();
    console.log("[desktop] embedded Postgres stopped");
  } catch (err) {
    console.error("[desktop] error stopping embedded Postgres:", err);
  }
}

app.on("window-all-closed", () => {
  // A restore in flight owns the server; before-quit waits for it.
  if (backupService?.status().running !== "restore") void stopAll();
  // Keep the app alive in the dock on macOS (standard behaviour).
  if (process.platform !== "darwin") app.quit();
});

let quitWaitingForRestore = false;
app.on("before-quit", (event) => {
  // Quitting mid-restore would kill the server and leave the databases half swapped.
  if (backupService?.status().running === "restore") {
    event.preventDefault();
    if (!quitWaitingForRestore) {
      quitWaitingForRestore = true;
      void backupService.whenIdle().finally(() => {
        quitWaitingForRestore = false;
        app.quit();
      });
    }
    return;
  }
  void stopAll();
});
process.on("SIGINT", () => {
  void stopAll().then(() => app.quit());
});
process.on("SIGTERM", () => {
  void stopAll().then(() => app.exit(0));
});

// ── Helpers ──────────────────────────────────────────────────────────────────

// dev server URL (ELECTRON_DEV_URL / DEV_SERVER_URL override, else 3000).
function devUrl(): string {
  return process.env.ELECTRON_DEV_URL || process.env.DEV_SERVER_URL || "http://127.0.0.1:3000";
}

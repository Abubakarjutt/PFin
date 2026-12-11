// Trivio desktop — embedded PostgreSQL engine.
//
// The Trivio schema uses NUMERIC(19,4) for every monetary value (a hard
// invariant — money is never stored as a float) plus Postgres-specific enum
// columns, so the app cannot swap in SQLite. Instead of asking the user to run
// Postgres in a separate process or a docker container, the desktop app ships
// and runs its OWN PostgreSQL inside the user's data directory:
//
//     <userData>/database   ←  PGDATA (the on-disk cluster)
//
// On first boot the cluster is created with `initdb`; on every boot the
// `postgres` server is started on a private loopback port and `prisma migrate
// deploy` applies any pending migrations (idempotent — a no-op when up to
// date). On quit the engine is stopped cleanly. The database is therefore part
// of the app, not an external service.
//
// Precedence (highest wins):
//   TRIVIO_DATABASE_MODE=external|embedded  forces a side
//   TRIVIO_DATABASE_URL                       an explicit external pointer
//   otherwise                                 EMBEDDED — the desktop default
//
// A bare DATABASE_URL alone does NOT select external: the desktop ships its own
// Postgres (see fetch-postgres.mjs), so a placeholder/legacy DATABASE_URL — e.g.
// the one in the shared .env.example — must not silently bypass the built-in
// engine and force a docker/external dependency. To use an external database,
// set TRIVIO_DATABASE_MODE=external (or TRIVIO_DATABASE_URL). No engine is
// started in that case, so the same server code runs unchanged.
//
// The heavy lifting (initdb / postgres / migrate) is a thin adapter around
// child_process.spawn. Every *decision* is a pure function so the whole module
// can be unit-tested without a real engine, a socket, or a GUI.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import net from "node:net";

// ── Types ────────────────────────────────────────────────────────────────────

export type DatabaseMode = "embedded" | "external";

// A fully-resolved description of the embedded cluster to (re)start.
export interface EmbeddedDbConfig {
  dataDir: string; // PGDATA on disk
  host: string; // loopback bind host (127.0.0.1)
  port: number; // chosen TCP port
  user: string; // superuser name
  password: string; // superuser password (loopback-only; trust auth)
  database: string; // database name
  initdbBinary: string; // path to the `initdb` executable
  postgresBinary: string; // path to the `postgres` executable
  libDir?: string; // shared-library dir (libpq/libicu etc.) next to bin/, if present
  shareDir?: string; // Postgres's "share" data dir (postgres.bki, timezone data, …), if present
  unixSocketDir: string; // where the unix-domain socket lives
}

// A located engine: the two executables plus optional shared-library/data dirs.
export interface PostgresBinaries {
  initdb: string;
  postgres: string;
  libDir?: string;
  // Postgres's "share" data dir (postgres.bki, system_views.sql, timezone
  // data, …). initdb hardcodes its compiled source location's ABSOLUTE path
  // to this at build time (e.g. Homebrew bakes in
  // /opt/homebrew/opt/postgresql@16/share/postgresql@16), which does not
  // exist on a machine without that exact same Homebrew formula installed.
  // Passed explicitly via initdb's `-L` flag so cluster creation does not
  // depend on that absolute path existing.
  shareDir?: string;
}

// The running engine, plus how to tear it down.
export interface DatabaseHandle {
  mode: DatabaseMode;
  url: string;
  host: string;
  port: number;
  dataDir: string;
  stop: () => Promise<void>;
  // Embedded only: the resolved engine config (binaries, port, credentials),
  // used by the backup feature to run pg_dump/pg_restore/psql against it.
  config?: EmbeddedDbConfig;
  // Embedded only: re-apply the Prisma migrations (after a restore swapped in
  // a database from an older app version).
  migrate?: () => Promise<void>;
}

// ── Pure decisions (unit-tested directly) ─────────────────────────────────────

// Decide whether to run an embedded engine or use an external database.
//
//   TRIVIO_DATABASE_MODE=external|embedded  forces a side (highest priority)
//   TRIVIO_DATABASE_URL                      → external (a deliberate pointer)
//   otherwise → embedded (the desktop default; a bare DATABASE_URL is ignored so
//                       a placeholder URL can't bypass the built-in engine)
export function decideDatabaseMode(env: NodeJS.ProcessEnv): DatabaseMode {
  const forced = (env.TRIVIO_DATABASE_MODE || "").trim().toLowerCase();
  if (forced === "external") return "external";
  if (forced === "embedded") return "embedded";
  // Only a *deliberate* external pointer selects external. A bare DATABASE_URL
  // (commonly a leftover/placeholder) must not bypass the built-in engine.
  if (env.TRIVIO_DATABASE_URL) return "external";
  return "embedded";
}

// Where the on-disk cluster lives. Overridable via TRIVIO_DB_DIR (tests /
// power users); otherwise under the Electron userData dir so it survives app
// updates and is isolated per user.
export function resolveDataDir(env: NodeJS.ProcessEnv, userDataDir: string): string {
  if (env.TRIVIO_DB_DIR) return env.TRIVIO_DB_DIR;
  return join(userDataDir, "database");
}

// The Prisma DATABASE_URL for the embedded engine.
export function buildDatabaseUrl(
  cfg: Pick<EmbeddedDbConfig, "host" | "port" | "user" | "password" | "database">
): string {
  const user = encodeURIComponent(cfg.user);
  const pw = cfg.password ? `:${encodeURIComponent(cfg.password)}` : "";
  return `postgresql://${user}${pw}@${cfg.host}:${cfg.port}/${cfg.database}`;
}

// Assemble a config from the environment + chosen port + resolved binaries.
export function buildConfig(
  env: NodeJS.ProcessEnv,
  opts: { userDataDir: string; port: number; binaries: PostgresBinaries }
): EmbeddedDbConfig {
  const dataDir = resolveDataDir(env, opts.userDataDir);
  return {
    dataDir,
    host: env.TRIVIO_DB_HOST || "127.0.0.1",
    port: opts.port,
    user: env.TRIVIO_DB_USER || "trivio",
    password: env.TRIVIO_DB_PASSWORD || "trivio",
    database: env.TRIVIO_DB_NAME || "trivio",
    initdbBinary: opts.binaries.initdb,
    postgresBinary: opts.binaries.postgres,
    libDir: opts.binaries.libDir,
    shareDir: opts.binaries.shareDir,
    unixSocketDir: env.TRIVIO_DB_SOCKET_DIR || join(dataDir, "sockets"),
  };
}

// `initdb` args: a UTF8 / C-locale cluster with trust auth on loopback. Trust
// auth is safe here because the server is bound to 127.0.0.1 only and is a
// single-user local install — there is no off-machine network surface.
export function renderInitdbArgs(cfg: EmbeddedDbConfig): string[] {
  const args = [
    "--username",
    cfg.user,
    "--auth-local",
    "trust",
    "--auth-host",
    "trust",
    "--encoding",
    "UTF8",
    "--locale",
    "C",
    "--no-locale",
  ];
  // Without this, initdb falls back to the absolute PGSHAREDIR it was
  // compiled with (e.g. Homebrew's /opt/homebrew/opt/postgresql@16/share/…),
  // which does not exist on a machine that doesn't have that exact Homebrew
  // formula installed — the shipped, portable engine's own share/ dir instead.
  if (cfg.shareDir) args.push("-L", cfg.shareDir);
  args.push(cfg.dataDir);
  return args;
}

// `postgres` server args: bind loopback only, keep the unix socket in a
// dedicated dir (not PGDATA), and cap connections for a single-user install.
export function renderServerArgs(
  cfg: EmbeddedDbConfig,
  platform: NodeJS.Platform = process.platform
): string[] {
  const args = [
    "-D",
    cfg.dataDir,
    "-c",
    `listen_addresses=${cfg.host}`,
    "-p",
    String(cfg.port),
    "-c",
    "max_connections=100",
  ];
  // Windows has no unix-domain sockets; Prisma connects over TCP regardless,
  // so the -k socket flag is only meaningful on POSIX.
  if (platform !== "win32") args.push("-k", cfg.unixSocketDir);
  return args;
}

// Locate the `initdb` + `postgres` executables. Resolution order:
//   1. TRIVIO_PG_BIN        — a directory containing initdb + postgres (dev/override)
//   2. <resources>/postgres/bin — the engine bundled with the app by the build step
//   3. <resources>/../embedded/bin — a project-local engine (dev convenience)
//   4. the system PATH       — only when allowPathFallback (i.e. unpackaged/dev)
//
// A packaged app (isPackaged) must NOT fall back to a mismatched system engine,
// so when allowPathFallback is false and nothing is found we return null and the
// caller loud-fails with guidance instead of starting the wrong binary.
// Find Postgres's "share" data dir next to a resolved bin/ dir. Homebrew kegs
// nest it one level further under a version-qualified name (share/postgresql@16)
// — that exact nesting matters: it is not just cosmetic, it is what lets
// Postgres's OWN relative-path relocation (used by the running `postgres`
// server, which has no CLI flag to point it at a share dir explicitly) find it
// again once the engine is copied somewhere other than its compile-time
// prefix. Portable archives (EDB) instead put the input files directly under
// share/.
function findShareDir(
  dir: string,
  exists: (p: string) => boolean,
  readDir: (p: string) => string[]
): string | undefined {
  const shareParent = join(dir, "..", "share");
  if (!exists(shareParent)) return undefined;
  const pgSub = readDir(shareParent).find((n) => n.startsWith("postgresql"));
  return pgSub ? join(shareParent, pgSub) : shareParent;
}

export function resolvePostgresBinaries(
  env: NodeJS.ProcessEnv,
  resourcesDir: string,
  exists: (p: string) => boolean = existsSync,
  allowPathFallback = false,
  platform: NodeJS.Platform = process.platform,
  readDir: (p: string) => string[] = (p) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  }
): PostgresBinaries | null {
  // Windows executables carry a .exe suffix; the EDB Windows engine is
  // self-contained (DLLs live in bin/, no sibling lib/ dir to locate).
  const exe = platform === "win32" ? ".exe" : "";
  const dirs = [
    env.TRIVIO_PG_BIN || "",
    join(resourcesDir, "postgres", "bin"),
    join(resourcesDir, "..", "embedded", "bin"),
  ];
  for (const dir of dirs) {
    if (!dir) continue;
    const initdb = join(dir, "initdb" + exe);
    if (exists(initdb)) {
      const libDir = exe ? undefined : join(dir, "..", "lib");
      return {
        initdb,
        postgres: join(dir, "postgres" + exe),
        libDir: libDir && exists(libDir) ? libDir : undefined,
        shareDir: findShareDir(dir, exists, readDir),
      };
    }
  }
  if (allowPathFallback) return { initdb: "initdb" + exe, postgres: "postgres" + exe };
  return null;
}

// A packaged Electron app's main executable IS the dock-visible app -- its
// Info.plist carries no LSUIElement. Any child process that re-launches it
// (the ELECTRON_RUN_AS_NODE trick, used both here for `prisma migrate deploy`
// and in main.ts for the app-server) gets its own Dock tile too, shown with a
// generic icon since it wasn't opened through LaunchServices. electron-builder
// already ships GPU/renderer/network-utility helper apps right alongside the
// main one with LSUIElement=1 set, and they're functionally identical
// binaries once ELECTRON_RUN_AS_NODE takes over -- so Node-runtime children
// redirect to one of them ("<App> Helper.app", the network-utility helper)
// to stay out of the Dock. No-op outside a packaged macOS build.
export function resolveHiddenNodeExecPath(
  isPackaged: boolean,
  resourcesDir: string,
  platformName: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
  fallback: string = process.execPath,
  // Electron names the helper "<main executable name> Helper" (here "Trivio PF Helper").
  appName: string = basename(process.execPath)
): string {
  if (!isPackaged || platformName !== "darwin") return fallback;
  const helperPath = join(
    resourcesDir,
    "..",
    "Frameworks",
    `${appName} Helper.app`,
    "Contents",
    "MacOS",
    `${appName} Helper`
  );
  return exists(helperPath) ? helperPath : fallback;
}

// Locate the command to run `prisma migrate deploy`. Resolution order:
//   1. TRIVIO_PRISMA_BIN   — explicit (dev/test)
//   2. <serverDir>/node_modules/.bin/prisma — the CLI shipped with the app
//   3. <serverDir>/node_modules/prisma/build/index.js — the package entry, run
//      with the current node runtime (ELECTRON_RUN_AS_NODE in a packaged app)
//   4. `npx prisma`        — dev convenience (needs network on first use)
export interface MigrateCommand {
  cmd: string;
  args: string[];
  cwd: string;
}
export function resolveMigrateCommand(
  env: NodeJS.ProcessEnv,
  serverDir: string,
  execPath = process.execPath,
  exists: (p: string) => boolean = existsSync
): MigrateCommand {
  if (env.TRIVIO_PRISMA_BIN) {
    return { cmd: env.TRIVIO_PRISMA_BIN, args: ["migrate", "deploy"], cwd: serverDir };
  }
  const binPrisma = join(serverDir, "node_modules", ".bin", "prisma");
  if (exists(binPrisma)) return { cmd: binPrisma, args: ["migrate", "deploy"], cwd: serverDir };
  const pkgEntry = join(serverDir, "node_modules", "prisma", "build", "index.js");
  if (exists(pkgEntry))
    return { cmd: execPath, args: [pkgEntry, "migrate", "deploy"], cwd: serverDir };
  return { cmd: "npx", args: ["prisma", "migrate", "deploy"], cwd: serverDir };
}

// Point `prisma migrate deploy` at the engines shipped inside the app. Without
// this the CLI hashes node_modules/@prisma/engines against its download cache
// (~/.cache/prisma) and, because code signing rewrote those binaries, copies the
// unsigned cached ones over them -- breaking the .app's signature on first
// launch -- or, with no cache, downloads engines from the network. Given an
// explicit path it uses the file as-is. Pure + injectable.
export function bundledPrismaEngineEnv(
  serverDir: string,
  env: Record<string, string | undefined> = {},
  list: (dir: string) => string[] = (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  }
): Record<string, string> {
  const dir = join(serverDir, "node_modules", "@prisma", "engines");
  const files = list(dir);
  const schema = files.find((f) => f.startsWith("schema-engine-"));
  const library = files.find((f) => /^(lib)?query_engine-/.test(f) && f.endsWith(".node"));
  const out: Record<string, string> = {};
  if (schema && !env.PRISMA_SCHEMA_ENGINE_BINARY) out.PRISMA_SCHEMA_ENGINE_BINARY = join(dir, schema);
  if (library && !env.PRISMA_QUERY_ENGINE_LIBRARY) out.PRISMA_QUERY_ENGINE_LIBRARY = join(dir, library);
  return out;
}

// A copied/portable engine (an EDB "binaries" tarball, a Homebrew keg copy, …)
// loads its shared libraries from a sibling `lib/` dir. EDB macOS binaries carry
// an `@executable_path/../lib` rpath so this is belt-and-suspenders there; on
// Linux the dynamic loader needs LD_LIBRARY_PATH to find libpq/libicu. Windows
// engines are self-contained, so no loader env is needed. Pure + injectable.
export function withEngineLibPath(
  env: NodeJS.ProcessEnv,
  libDir: string | undefined,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  if (!libDir || platform === "win32") return env;
  const key = platform === "darwin" ? "DYLD_LIBRARY_PATH" : "LD_LIBRARY_PATH";
  const prev = env[key];
  return { ...env, [key]: prev ? `${libDir}:${prev}` : libDir };
}

// A GUI app launched from the Dock/Finder (not a Terminal) is started directly
// by launchd, which does NOT source the user's shell rc files -- so LANG/LC_ALL
// are typically unset in its environment, unlike a Terminal-launched process.
// On macOS this triggers a real Postgres startup failure: some system
// framework lazily spins up a thread while resolving an unset/invalid locale,
// and postgres's own post-fork safety check then aborts with "FATAL: postmaster
// became multithreaded during startup" (its own HINT: "Set the LC_ALL
// environment variable to a valid locale."). The cluster itself is always
// initialised with `--locale C` (see renderInitdbArgs), so forcing the same C
// locale here for initdb/the server process is both the fix and the
// consistent choice -- and C is guaranteed available on any POSIX system,
// unlike e.g. en_US.UTF-8. Only fills in when absent, so an explicit user
// override of LC_ALL/LANG is respected. Pure + injectable.
export function withSafeLocale(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (env.LC_ALL && env.LANG) return env;
  return { ...env, LC_ALL: env.LC_ALL ?? "C", LANG: env.LANG ?? "C" };
}

// ── Injectable helpers ────────────────────────────────────────────────────────

// Pick a free loopback TCP port.
export function pickPort(host = "127.0.0.1"): Promise<number> {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.once("error", rej);
    srv.listen(0, host, () => {
      const addr = srv.address();
      srv.close(() => res(typeof addr === "object" && addr ? addr.port : 0));
    });
  });
}

// Wait until the engine accepts a TCP connection on its port (or time out).
export function waitForPort(host: string, port: number, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.connect(port, host, () => {
        sock.destroy();
        resolve();
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() - start > timeoutMs) {
          return reject(new Error(`timed out waiting for embedded Postgres on ${host}:${port}`));
        }
        setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

function waitForExit(child: ChildProcess): Promise<{ code: number | null }> {
  return new Promise((resolve, reject) => {
    child.on("exit", (code) => resolve({ code }));
    child.on("error", (err) => reject(err));
  });
}

// ── Engine lifecycle (thin adapters around spawn; injectable for tests) ────────

export interface StartEmbeddedOptions {
  env: NodeJS.ProcessEnv;
  userDataDir: string;
  resourcesDir: string;
  serverDir: string;
  isPackaged?: boolean;
  // injectable
  spawnImpl?: typeof spawn;
  existsSyncImpl?: typeof existsSync;
  mkdirSyncImpl?: typeof mkdirSync;
  rmSyncImpl?: typeof rmSync;
  readdirSyncImpl?: typeof readdirSync;
  pickPortImpl?: () => Promise<number>;
  waitForReady?: (host: string, port: number, timeoutMs?: number) => Promise<void>;
  ensureMigrated?: (
    cfg: EmbeddedDbConfig,
    serverDir: string,
    env: NodeJS.ProcessEnv
  ) => Promise<void>;
  log?: (msg: string) => void;
}

// Start (initialising + migrating) an embedded engine and return a handle.
export async function startEmbeddedDatabase(opts: StartEmbeddedOptions): Promise<DatabaseHandle> {
  const spawnImpl = opts.spawnImpl ?? spawn;
  const exists = opts.existsSyncImpl ?? existsSync;
  const mkdir = opts.mkdirSyncImpl ?? mkdirSync;
  const rm = opts.rmSyncImpl ?? rmSync;
  const readDir = opts.readdirSyncImpl ?? readdirSync;
  const log = opts.log ?? ((m: string) => console.log(m));

  const binaries = resolvePostgresBinaries(
    opts.env,
    opts.resourcesDir,
    exists,
    opts.isPackaged !== true
  );
  if (!binaries) {
    throw new Error(
      "No embedded Postgres engine was found. Set TRIVIO_PG_BIN to a directory containing " +
        "`initdb` + `postgres`, run `npm run fetch:pg` to bundle the engine, or point " +
        "DATABASE_URL at an external database."
    );
  }

  const port = await (opts.pickPortImpl ?? pickPort)();
  const cfg = buildConfig(opts.env, { userDataDir: opts.userDataDir, port, binaries });
  mkdir(cfg.dataDir, { recursive: true });

  // A portable engine finds its shared libs via a sibling lib/ dir; surface it to
  // the loader so a copied EDB/keg engine runs even without a baked-in rpath.
  const childEnv = withSafeLocale(withEngineLibPath(opts.env, cfg.libDir));

  // 1. Create the cluster on first run. PG_VERSION marks an initialised data dir.
  if (!exists(join(cfg.dataDir, "PG_VERSION"))) {
    // cfg.dataDir is exclusively owned by this engine (nothing else ever
    // writes here), so if it's non-empty without a PG_VERSION marker, the
    // only way that happens is a PREVIOUS initdb run that died partway
    // through (crash, disk full, an earlier buggy build, …) before reaching
    // the point where it writes PG_VERSION. initdb refuses to run again into
    // a non-empty directory ("exists but is not empty"), which otherwise
    // fails every subsequent launch forever with no way to recover short of
    // a user manually deleting an app-data folder. Safe to clear and retry.
    let hasStaleContents = false;
    try {
      hasStaleContents = readDir(cfg.dataDir).length > 0;
    } catch {
      hasStaleContents = false;
    }
    if (hasStaleContents) {
      log(`[db] clearing stale/partial data dir at ${cfg.dataDir} (no PG_VERSION — likely a previously failed initdb run)`);
      rm(cfg.dataDir, { recursive: true, force: true });
      mkdir(cfg.dataDir, { recursive: true });
    }
    log(`[db] initialising embedded Postgres data dir at ${cfg.dataDir}`);
    const init = spawnImpl(cfg.initdbBinary, renderInitdbArgs(cfg), {
      stdio: "pipe",
      env: childEnv,
    });
    // initdb's own stderr names the actual failure (e.g. a missing share-dir
    // input file) — surface it instead of a bare exit code, or the only
    // diagnostic a user ever sees is "initdb failed (exit 1)".
    let initOutput = "";
    init.stdout?.on("data", (d: Buffer) => {
      initOutput += String(d);
    });
    init.stderr?.on("data", (d: Buffer) => {
      initOutput += String(d);
    });
    const { code } = await waitForExit(init);
    if (code !== 0) {
      const detail = initOutput.trim();
      throw new Error(
        `initdb failed (exit ${code}); data dir: ${cfg.dataDir}` + (detail ? `\n${detail}` : "")
      );
    }
  }

  // 2. Start the server. unixSocketDir is created here, not up front with dataDir --
  // it must exist only once initdb (and any stale-dir clearing above) is done: it's a
  // child of dataDir, so creating it earlier made a truly fresh dataDir look
  // non-empty to the stale-data check above (false-positive "stale" clear on every
  // first run), and after a real clear-and-retry it was deleted along with the rest
  // of dataDir and never recreated, so the server always failed with "could not
  // create lock file ... No such file or directory" -- a crash so fast it hid
  // behind the full 30s readiness timeout until the server's own output was
  // captured (see below).
  mkdir(cfg.unixSocketDir, { recursive: true });
  log(`[db] starting embedded Postgres on ${cfg.host}:${cfg.port}`);
  const server = spawnImpl(cfg.postgresBinary, renderServerArgs(cfg), {
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv,
  });
  // Same "swallowed diagnostics" fix already applied to initdb above: the server
  // can log real, specific reasons for failing on stderr (bad config, permission
  // errors, a socket path problem, ...) and this is the only place that output
  // is ever produced -- without capturing it, a startup failure surfaces to the
  // user as a bare, generic timeout with zero information about the real cause.
  let serverOutput = "";
  server.stdout?.on("data", (d: Buffer) => {
    const text = String(d);
    serverOutput += text;
    log(`[db:out] ${text.trimEnd()}`);
  });
  server.stderr?.on("data", (d: Buffer) => {
    const text = String(d);
    serverOutput += text;
    log(`[db:err] ${text.trimEnd()}`);
  });

  // 3. Wait for it to accept connections. The server can also die before ever
  // opening the port (bad config, permissions, a crash) -- polling the port
  // alone can't tell that apart from "just slow", so race the wait against the
  // process's own exit, and turn either failure into one error carrying the
  // server's actual captured output.
  const earlyExit = new Promise<never>((_resolve, reject) => {
    server.once("exit", (code) => {
      reject(new Error(`embedded Postgres exited unexpectedly (code ${code}) before becoming ready`));
    });
    server.once("error", (err) => reject(err));
  });
  earlyExit.catch(() => {}); // observed via Promise.race below; prevents an unhandled rejection if it loses the race
  try {
    await Promise.race([(opts.waitForReady ?? waitForPort)(cfg.host, cfg.port, 30000), earlyExit]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const detail = serverOutput.trim();
    throw new Error(message + (detail ? `\n${detail}` : ""));
  }

  // 4. Apply migrations (idempotent — a no-op when the schema is current). A
  // test-supplied override fully replaces this step (no nodeExecPath resolution
  // needed); the real implementation additionally needs the resolved
  // hidden-node path so a packaged macOS build doesn't spawn a second,
  // generic-icon Dock tile for this child (see resolveHiddenNodeExecPath).
  const migrate = () =>
    opts.ensureMigrated
      ? opts.ensureMigrated(cfg, opts.serverDir, opts.env)
      : ensureMigrated(
          cfg,
          opts.serverDir,
          opts.env,
          undefined,
          undefined,
          undefined,
          resolveHiddenNodeExecPath(opts.isPackaged === true, opts.resourcesDir, process.platform, exists)
        );
  await migrate();

  return {
    mode: "embedded",
    url: buildDatabaseUrl(cfg),
    host: cfg.host,
    port: cfg.port,
    dataDir: cfg.dataDir,
    config: cfg,
    migrate,
    stop: () => stopDatabaseProcess(server, log),
  };
}

// Apply the Prisma migration ledger to the (fresh) embedded cluster.
export async function ensureMigrated(
  cfg: EmbeddedDbConfig,
  serverDir: string,
  env: NodeJS.ProcessEnv,
  spawnImpl: typeof spawn = spawn,
  exists: (p: string) => boolean = existsSync,
  log: (m: string) => void = (m) => console.log(m),
  nodeExecPath: string = process.execPath
): Promise<void> {
  const cmd = resolveMigrateCommand(env, serverDir, nodeExecPath, exists);
  const url = buildDatabaseUrl(cfg);
  const childEnv = {
    ...withEngineLibPath(env, cfg.libDir),
    ...bundledPrismaEngineEnv(serverDir, env),
    DATABASE_URL: url,
    // resolveMigrateCommand's package-entry fallback runs the resolved node
    // executable as its own interpreter (no system `node` required). In a
    // packaged app that's an Electron binary, so without this it launches
    // a second full GUI instance instead of running the script — the same
    // reason main.ts sets this for the app-server spawn. A no-op outside
    // Electron (plain `node` ignores the variable).
    ...(cmd.cmd === nodeExecPath ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
  log(`[db] applying migrations: ${cmd.cmd} ${cmd.args.join(" ")} (DATABASE_URL=${url})`);
  const child = spawnImpl(cmd.cmd, cmd.args, { cwd: cmd.cwd, env: childEnv, stdio: "pipe" });
  // Same "swallowed diagnostics" fix already applied to initdb and the server
  // spawn: without capturing this, a migration failure (a missing bundled
  // dependency, a schema error, ...) surfaces as a bare, uninformative
  // "(exit 1)" with no way to tell what actually went wrong.
  let migrateOutput = "";
  child.stdout?.on("data", (d: Buffer) => {
    migrateOutput += String(d);
  });
  child.stderr?.on("data", (d: Buffer) => {
    migrateOutput += String(d);
  });
  const { code } = await waitForExit(child);
  if (code !== 0) {
    const detail = migrateOutput.trim();
    throw new Error(
      `prisma migrate deploy failed (exit ${code}) for ${url}` + (detail ? `\n${detail}` : "")
    );
  }
}

// Stop a running engine: SIGTERM, then SIGKILL as a backstop. Idempotent.
export function stopDatabaseProcess(
  server: ChildProcess | null | undefined,
  log: (m: string) => void = () => {}
): Promise<void> {
  if (!server || server.killed) return Promise.resolve();
  log("[db] stopping embedded Postgres");
  server.kill("SIGTERM");
  return new Promise((resolve) => {
    const kill = setTimeout(() => {
      if (!server.killed) server.kill("SIGKILL");
      resolve();
    }, 10000);
    server.once("exit", () => {
      clearTimeout(kill);
      resolve();
    });
  });
}

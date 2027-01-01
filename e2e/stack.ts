/**
 * What the end-to-end tests run against: a throwaway Convex backend on this machine and the production
 * build of the app talking to it. It lives in `.e2e/` with a copy of `convex/` and `shared/`, so the
 * repo's own `.env.local`, and the deployment it names, are never read or written.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { APP_URL, BACKEND_PORT, BACKEND_URL, SITE_PORT } from "./ports.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORK = path.join(ROOT, ".e2e");
const BACKEND = path.join(WORK, "backend");
const bin = (name: string) => path.join(ROOT, "node_modules", ".bin", name);

/** This shell's environment without anything that could point at a real deployment or app config. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITE_|CONVEX_|VERCEL)/.test(k)));
  return { ...env, CONVEX_AGENT_MODE: "anonymous", ...extra };
}

/** Runs a Convex CLI command against the throwaway backend, and returns what it printed. */
export function convex(...args: string[]): string {
  const env = readFileSync(path.join(BACKEND, ".env.local"), "utf8");
  if (!env.includes(`VITE_CONVEX_URL=${BACKEND_URL}`)) throw new Error("The end-to-end tests only ever talk to their own local backend");
  return execFileSync(bin("convex"), args, { cwd: BACKEND, env: cleanEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function start(name: string, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  // its own process group: the Convex CLI starts the backend as a child, and both have to stop
  const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const log = createWriteStream(path.join(WORK, `${name}.log`));
  child.stdout!.pipe(log); child.stderr!.pipe(log);
  return child;
}
const stop = (child: ChildProcess) => { try { process.kill(-child.pid!, "SIGTERM"); } catch { /* already gone */ } };

async function until(what: string, child: ChildProcess, ready: () => Promise<boolean> | boolean, ms = 120_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (child.exitCode !== null) throw new Error(`${what} stopped. See .e2e/*.log`);
    if (await (async () => ready())().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${what} did not start in time. See .e2e/*.log`);
}
const answers = (url: string) => fetch(url).then((r) => r.ok, () => false);

export default async function setup() {
  for (const url of [BACKEND_URL, APP_URL]) if (await answers(url)) throw new Error(`Something already answers on ${url}. Stop it first, so the tests cannot run against it.`);
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(BACKEND, { recursive: true });
  for (const f of ["convex", "shared", "package.json", "tsconfig.json"]) if (existsSync(path.join(ROOT, f))) cpSync(path.join(ROOT, f), path.join(BACKEND, f), { recursive: true });
  symlinkSync(path.join(ROOT, "node_modules"), path.join(BACKEND, "node_modules"), "dir");

  const running: ChildProcess[] = [];
  const teardown = () => { for (const c of running) stop(c); };
  try {
    const backend = start("convex", bin("convex"), ["dev", "--typecheck", "disable", "--local-cloud-port", String(BACKEND_PORT), "--local-site-port", String(SITE_PORT)], BACKEND, cleanEnv());
    running.push(backend);
    const log = path.join(WORK, "convex.log");
    const build = new Promise<void>((resolve, reject) => {
      const b = start("build", bin("vite"), ["build", "--outDir", path.join(WORK, "dist"), "--emptyOutDir"], ROOT, cleanEnv({ VITE_CONVEX_URL: BACKEND_URL, VITE_E2E_AUTH: "1" }));
      b.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("The app did not build. See .e2e/build.log"))));
    });
    await Promise.all([build, until("The Convex backend", backend, () => readFileSync(log, "utf8").includes("functions ready"))]);

    // what `npx @convex-dev/auth` sets up, and the password sign-in that only a local deployment accepts (convex/auth.ts)
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    convex("env", "set", `JWT_PRIVATE_KEY=${privateKey.export({ type: "pkcs8", format: "pem" }).toString().trimEnd().replace(/\n/g, " ")}`);
    convex("env", "set", `JWKS=${JSON.stringify({ keys: [{ use: "sig", ...publicKey.export({ format: "jwk" }) }] })}`);
    convex("env", "set", `SITE_URL=${APP_URL}`);
    convex("env", "set", "E2E_AUTH=1");

    const app = start("app", bin("vite"), ["preview", "--outDir", path.join(WORK, "dist"), "--port", new URL(APP_URL).port, "--strictPort"], ROOT, cleanEnv());
    running.push(app);
    await until("The app", app, () => answers(APP_URL));
  } catch (e) { teardown(); throw e; }
  return teardown;
}

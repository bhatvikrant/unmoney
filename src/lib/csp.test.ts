import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { checkConvexHost } from "../../scripts/vite-csp";

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
type Rule = { type: string; value: string };
const policies = (JSON.parse(read("vercel.json")) as { headers: { has?: Rule[]; missing?: Rule[]; headers: { key: string; value: string }[] }[] }).headers
  .flatMap((h) => h.headers.filter((x) => x.key === "Content-Security-Policy").map((x) => ({ has: h.has, missing: h.missing, csp: x.value })));
const live = policies.find((p) => p.missing)!;
const preview = policies.find((p) => p.has)!;

test("the Content-Security-Policy allows index.html's inline script, by its hash", () => {
  // vercel.json names the one inline script by hash. Edit that script and the browser refuses to run it
  // (no theme before paint, no "standalone" class) until the hash there is replaced with the one printed here.
  const inline = [...read("index.html").matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  expect(inline).toHaveLength(1);
  for (const { csp } of policies) for (const script of inline) expect(csp).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
});

test("scripts run only from the app's own address, and the live app talks to one Convex deployment", () => {
  expect(live.csp).toMatch(/script-src 'self' 'sha256-[^']+' 'wasm-unsafe-eval';/);
  // blob: is for the Excel export and the sounds, which start workers from their own code; those obey script-src too
  expect(live.csp).toContain("worker-src 'self' blob:;");
  // the only wildcard left: Google serves profile pictures from several hosts
  expect(live.csp.match(/[^\s;]*\*[^\s;]*/g)).toEqual(["https://*.googleusercontent.com"]);
});

test("every address gets exactly one policy, and only a preview's is wider, for the Convex deployment each branch has", () => {
  expect(policies).toHaveLength(2);
  expect(live.missing).toEqual(preview.has);
  expect(live.csp.replaceAll("brilliant-cheetah-609", "*")).toBe(preview.csp);
  const host = new RegExp(`^${preview.has![0].value}$`);
  expect(host.test("unmoney-git-some-branch-someone.vercel.app")).toBe(true);
  for (const other of ["unmoney.vikrantbhat.com", "unmoney.vercel.app"]) expect(host.test(other)).toBe(false);
});

test("a production build for a Convex deployment the policy does not allow stops", () => {
  expect(() => checkConvexHost("https://brilliant-cheetah-609.convex.cloud", "production")).not.toThrow();
  expect(() => checkConvexHost("https://some-other-1.convex.cloud", "production")).toThrow(/does not allow/);
  expect(() => checkConvexHost("", "production")).toThrow(/not set/);
  expect(() => checkConvexHost("https://some-other-1.convex.cloud", "preview")).not.toThrow();
});

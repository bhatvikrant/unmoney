import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

/**
 * vercel.json's Content-Security-Policy names the one Convex deployment the live app may talk to. A production
 * build for another one would load and then reach nothing, so it stops here instead, before anything is deployed.
 */
export function checkConvexHost(url = process.env.VITE_CONVEX_URL, vercelEnv = process.env.VERCEL_ENV): void {
  if (vercelEnv !== "production") return;
  const host = url ? new URL(url).host : "";
  if (!host || !readFileSync(new URL("../vercel.json", import.meta.url), "utf8").includes(`https://${host} wss://${host} `))
    throw new Error(`The Content-Security-Policy in vercel.json does not allow this build's Convex deployment (${host || "VITE_CONVEX_URL is not set"}). Change it there first.`);
}

export const cspCheck = (): Plugin => ({ name: "unmoney-csp-check", apply: "build", buildStart: () => checkConvexHost() });

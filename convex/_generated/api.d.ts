/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accessLog from "../accessLog.js";
import type * as account from "../account.js";
import type * as admin from "../admin.js";
import type * as ai from "../ai.js";
import type * as aiConsent from "../aiConsent.js";
import type * as auth from "../auth.js";
import type * as crons from "../crons.js";
import type * as files from "../files.js";
import type * as gmail from "../gmail.js";
import type * as http from "../http.js";
import type * as imports from "../imports.js";
import type * as lib_aiSpend from "../lib/aiSpend.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_changes from "../lib/changes.js";
import type * as lib_claude from "../lib/claude.js";
import type * as lib_fxFeed from "../lib/fxFeed.js";
import type * as lib_gmailApi from "../lib/gmailApi.js";
import type * as lib_gmailCrypto from "../lib/gmailCrypto.js";
import type * as lib_photoLinks from "../lib/photoLinks.js";
import type * as lib_photos from "../lib/photos.js";
import type * as lib_posthog from "../lib/posthog.js";
import type * as lib_snapshot from "../lib/snapshot.js";
import type * as migrations from "../migrations.js";
import type * as passcode from "../passcode.js";
import type * as recapAi from "../recapAi.js";
import type * as refile from "../refile.js";
import type * as repeats from "../repeats.js";
import type * as seed from "../seed.js";
import type * as sync from "../sync.js";
import type * as unFuel from "../unFuel.js";
import type * as usage from "../usage.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accessLog: typeof accessLog;
  account: typeof account;
  admin: typeof admin;
  ai: typeof ai;
  aiConsent: typeof aiConsent;
  auth: typeof auth;
  crons: typeof crons;
  files: typeof files;
  gmail: typeof gmail;
  http: typeof http;
  imports: typeof imports;
  "lib/aiSpend": typeof lib_aiSpend;
  "lib/auth": typeof lib_auth;
  "lib/changes": typeof lib_changes;
  "lib/claude": typeof lib_claude;
  "lib/fxFeed": typeof lib_fxFeed;
  "lib/gmailApi": typeof lib_gmailApi;
  "lib/gmailCrypto": typeof lib_gmailCrypto;
  "lib/photoLinks": typeof lib_photoLinks;
  "lib/photos": typeof lib_photos;
  "lib/posthog": typeof lib_posthog;
  "lib/snapshot": typeof lib_snapshot;
  migrations: typeof migrations;
  passcode: typeof passcode;
  recapAi: typeof recapAi;
  refile: typeof refile;
  repeats: typeof repeats;
  seed: typeof seed;
  sync: typeof sync;
  unFuel: typeof unFuel;
  usage: typeof usage;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};

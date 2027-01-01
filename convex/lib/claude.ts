/**
 * The only way to Claude. Whether the person may use AI (lib/auth.ts aiAllowed) is read again right
 * before every call, so turning AI off also stops work already under way: the rest of a Gmail check,
 * the later batches of a statement, the next turn of a question. Nothing else may import the SDK
 * (claude.test.ts).
 */
import Anthropic from "@anthropic-ai/sdk";
import { ConvexError } from "convex/values";
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { AI_OFF_MESSAGE } from "../../shared/aiConsent";

/** AI is off for this person. Its message is meant for them. */
export class AiOff extends ConvexError<string> {
  constructor() { super(AI_OFF_MESSAGE); }
}

export async function callClaude(ctx: ActionCtx, userId: Id<"users">, params: Anthropic.MessageCreateParamsNonStreaming, timeout: number): Promise<Anthropic.Message> {
  if (!(await ctx.runQuery(internal.ai.allowed, { userId }))) throw new AiOff();
  return new Anthropic({ timeout, maxRetries: 1 }).messages.create(params);
}

/**
 * Proof that a Help chat answer really came from the site (audit round 3,
 * Claude L7).
 *
 * The chat's transcript lives in the visitor's browser and comes back with a
 * ticket, so anyone could post a ticket whose "assistant" lines say whatever
 * they like ("the assistant promised a refund"). Each answer the chat route
 * returns now carries `sig`, an HMAC of its exact text under AUTH_SECRET. A
 * ticket keeps an assistant line as the assistant's only if its signature
 * checks out; any other is kept but marked `unverified`, and the owner alert
 * and Admin > Support say so.
 *
 * SERVER ONLY.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

const LABEL = "makobot.chat-turn.v1\n";

export function signAssistantTurn(text: string): string | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret) return null;
  return createHmac("sha256", secret).update(LABEL + text).digest("base64url");
}

export function assistantTurnIsGenuine(text: string, sig: unknown): boolean {
  if (typeof sig !== "string" || sig.length > 100) return false;
  const want = signAssistantTurn(text);
  if (!want) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

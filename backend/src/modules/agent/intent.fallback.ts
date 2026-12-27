import { normalizeText } from "../knowledge/knowledge.matching.ts";
import type { ExtractIntentResult } from "./agent.aiClient.ts";
import { productsNamedIn } from "./matching.service.ts";

/**
 * Module 5 — stand-in for Gemini's intent extraction when it is overloaded or out
 * of quota. Rule-based and deliberately cautious: it only acts when the message
 * names a product from THIS shop's catalog (or is a plain yes/no to a draft), and
 * an order still becomes a draft the customer must confirm. Anything it isn't sure
 * about returns null, so the caller degrades exactly as before.
 */

// Wording that asks to BUY rather than just ask about stock (EN + Roman-Urdu).
export const ORDER_WORDING =
  /\b(want(?! to (know|ask|see))|order|buy|purchase|book|add|give me|send me|take|need|(can|could|may) i (have|get)|chahiye|chahiyay|chahye|lena|lelo|le lo|dedo|de do|de den|bhej|mangwana|kardo|kar do|kardein|kar den)\b/;
// About an existing order or a problem — never guess a new order from these.
const NOT_A_NEW_ORDER =
  /\b(my order|mera order|late|refund|return|exchange|complain|complaint|broken|wrong|where is|kahan|kab|cancel|deliver|delivery|delivered|status)\b/;
const ASKING =
  /\b(do you have|have you|is there|available|in stock|price|rate|how much|kitne|kitna|kitni|mojood|milega|milta|kya)\b/;

const YES = new Set([
  "yes", "yeah", "yep", "yup", "ok", "okay", "okk", "sure", "confirm", "confirmed", "done",
  "haan", "han", "haa", "ji", "jee", "theek", "thik", "bilkul", "sahi", "acha", "achha", "ہاں", "جی",
]);
const NO = new Set(["no", "nope", "nahi", "nahin", "nhi", "cancel", "نہیں"]);
// Words that may ride along with a yes/no without changing it ("yes please", "cancel it").
const PADDING = new Set([
  "please", "plz", "it", "order", "my", "the", "this", "hai", "he", "karo", "kardo", "kar",
  "kr", "do", "den", "dein", "kardein", "krdo", "thanks", "thank", "you", "sir",
]);

/** A reply that is nothing but a yes or a no; null for everything else. */
export function plainYesNo(text: string): "yes" | "no" | null {
  const tokens = normalizeText(text).split(" ").filter(Boolean);
  if (tokens.length === 0 || tokens.length > 6) return null;
  if (!tokens.every((t) => YES.has(t) || NO.has(t) || PADDING.has(t))) return null;
  const yes = tokens.some((t) => YES.has(t));
  const no = tokens.some((t) => NO.has(t));
  return yes === no ? null : yes ? "yes" : "no";
}

/** "what's" / "I'm" must not leave a stray "s" / "m" that reads as a size. */
export function dropContractions(text: string): string {
  return text.replace(/['’](s|m|d|ll|re|ve)\b/gi, "");
}

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, teen: 3, char: 4, panch: 5, paanch: 5,
};
const NUMBER_RE = `(\\d{1,4})(?:\\s?[a-z]+)?|(${Object.keys(NUMBERS).join("|")})`;

export async function fallbackIntent(
  retailerId: string,
  rawText: string,
  awaitingConfirmation: boolean,
): Promise<ExtractIntentResult | null> {
  if (awaitingConfirmation) {
    const answer = plainYesNo(rawText);
    if (answer) return { intent: answer === "yes" ? "CONFIRM" : "CANCEL", items: [] };
  }

  const text = normalizeText(dropContractions(rawText));
  if (NOT_A_NEW_ORDER.test(text)) return null;
  const named = await productsNamedIn(retailerId, text);
  if (named.length === 0) return null;

  // Quantity: with one product, any number outside its name ("kurti 2 medium"); with
  // several, only the number just before each name ("2 kurti and 3 dupatta").
  const items = named.map(({ product_name, phrase }) => {
    const at = text.indexOf(phrase);
    const scope =
      named.length === 1
        ? `${text.slice(0, at)} ${text.slice(at + phrase.length)}`
        : text.slice(0, at).split(" ").slice(-4).join(" ");
    const all = [...scope.matchAll(new RegExp(`\\b(?:${NUMBER_RE})\\b`, "g"))];
    const hit = named.length === 1 ? all[0] : all[all.length - 1];
    const quantity = hit ? (hit[1] ? Number(hit[1]) : NUMBERS[hit[2]!]!) : 1;
    return {
      product_mention: product_name,
      quantity: Math.max(1, quantity),
      hasNumber: Boolean(hit?.[1]) || quantity > 1,
      // Colour/size words are picked out of the message by the variant resolver.
      attribute_terms: named.length === 1 ? [text] : [],
    };
  });

  const asking = rawText.includes("?") || ASKING.test(text);
  const ordering =
    ORDER_WORDING.test(text) || (!asking && items.some((i) => i.hasNumber));
  const clean = items.map(({ hasNumber: _n, ...item }) => ({ ...item, unit: "" }));
  if (awaitingConfirmation) {
    return asking && !ordering ? null : { intent: "MODIFY", items: clean };
  }
  return { intent: ordering ? "ORDER" : "AVAILABILITY", items: clean };
}

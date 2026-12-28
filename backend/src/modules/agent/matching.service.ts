import { env } from "../../config/env.ts";
import { prisma } from "../../lib/prisma.ts";
import { fuzzyWordMatch, normalizeText } from "../knowledge/knowledge.matching.ts";
import { effectivePrice, isDiscountLive } from "../product/pricing.ts";
import {
  chooseProduct,
  matchProductSemantic,
  rebuildSemanticIndex,
  translateMention,
} from "./agent.aiClient.ts";
import { normalizeUnit, resolveFulfillment } from "./units.ts";

// "needs_variant" (Module 4) — the mention resolved to a variant PARENT but the
// specific variant isn't pinned down yet (attributes missing/ambiguous, or the
// requested combination doesn't exist). The turn builder turns this into a
// clarify question and stashes pending_variant_selection.
export type MatchStatus = "matched" | "clarify" | "none" | "needs_variant";

export interface MatchedProduct {
  product_id: string;
  product_name: string;
  // `price` is the EFFECTIVE (customer-facing) price — the discounted price when an
  // applied promotion is live, else the list price. `original_price` +
  // `discount_percent` let a reply show "was X, now Y (Z% OFF)".
  price: string;
  original_price: string;
  discount_percent: number | null;
  stock_quantity: number;
  // Generic unit/pack model (Module 5 unit-aware ordering).
  unit: string;
  pack_size: number;
}

// Carried on a "needs_variant" match so the turn builder can ask the right
// question and remember where to resume (Module 4 product variants).
export interface VariantContext {
  parent_product_id: string;
  parent_name: string;
  // The values detected so far (e.g. { Color: "Blue" }) — accumulated across turns.
  detected_values: Record<string, string>;
  // Axes still needed to pin a single variant (e.g. ["Size"]).
  missing_axes: string[];
  // For each still-needed axis, the values actually offered by the remaining
  // candidates (what to list back to the customer).
  options: Record<string, string[]>;
  // How many variants still match the detected values (0 = combo unavailable).
  candidate_count: number;
}

export interface MentionMatch {
  mention: string;
  // Number of STOCK ITEMS (packs) to fulfill/deduct — resolved from the requested
  // amount+unit against the product's pack size (0 when there's a unit_issue).
  quantity: number;
  status: MatchStatus;
  tier: 1 | 2 | null; // which tier resolved it (null when unmatched with no tier-2 hit)
  score: number | null; // cosine score for tier-2, null for tier-1
  product: MatchedProduct | null;
  // The raw amount + unit the customer asked for (for messaging), and — when the
  // request can't be met by the product's pack size — why. Only set on matches.
  requested_amount?: number;
  requested_unit?: string | null;
  unit_issue?: "amount_not_in_packs" | "incompatible_unit";
  // Set only when status === "needs_variant".
  variant_context?: VariantContext;
}

const norm = (s: string): string => s.trim().toLowerCase();

// The product-row fields needed to resolve effective (discount-aware) pricing.
const productPricingSelect = {
  product_id: true,
  product_name: true,
  price: true,
  discount_percent: true,
  discounted_price: true,
  discount_expires_at: true,
  stock_quantity: true,
  unit: true,
  pack_size: true,
} as const;

// Pricing fields + the variant columns (Module 4) so a matched row can be checked
// for is_variant_parent and a child can be filtered by its variant_values.
const variantAwareSelect = {
  ...productPricingSelect,
  is_variant_parent: true,
  parent_product_id: true,
  variant_attributes: true,
  variant_values: true,
} as const;

function toMatched(p: {
  product_id: string;
  product_name: string;
  price: import("../../../generated/prisma/client.ts").Prisma.Decimal;
  discount_percent: import("../../../generated/prisma/client.ts").Prisma.Decimal | null;
  discounted_price: import("../../../generated/prisma/client.ts").Prisma.Decimal | null;
  discount_expires_at: Date | null;
  stock_quantity: number;
  unit: string;
  pack_size: { toString(): string };
}): MatchedProduct {
  const live = isDiscountLive(p);
  return {
    product_id: p.product_id,
    product_name: p.product_name,
    // Effective price: the discounted price while a promotion is live, else list.
    price: effectivePrice(p).toString(),
    original_price: p.price.toString(),
    discount_percent: live && p.discount_percent != null ? Number(p.discount_percent) : null,
    stock_quantity: p.stock_quantity,
    unit: p.unit,
    pack_size: Number(p.pack_size),
  };
}

/** Build the unit-aware fields of a MentionMatch (packs to fulfill + any issue). */
function withFulfillment(
  base: MentionMatch,
  product: MatchedProduct,
  amount: number,
  unitRaw: string | null,
): MentionMatch {
  const f = resolveFulfillment(product, amount, unitRaw);
  return {
    ...base,
    quantity: f.packs,
    requested_amount: amount,
    requested_unit: normalizeUnit(unitRaw),
    unit_issue: f.issue,
  };
}

/** Tokenize for fuzzy matching (normalized; punctuation stripped, lowercased). */
function fuzzyTokens(s: string): string[] {
  return normalizeText(s).split(" ").filter((t) => t.length > 0);
}

// Urdu-script letters commonly swapped in casual typing (د/ڈ, ت/ٹ, ر/ڑ, ہ/ھ, ی/ے,
// ک/گ) — treated as one "first letter" for typo correction.
const URDU_FIRST_LETTER: Record<string, string> = {
  "ڈ": "د", "ٹ": "ت", "ڑ": "ر", "ھ": "ہ", "ے": "ی", "گ": "ک",
};
function sameFirstLetter(a: string, b: string): boolean {
  const f = (s: string) => URDU_FIRST_LETTER[s[0]] ?? s[0];
  return f(a) === f(b);
}

/**
 * Tier-1 FUZZY fallback — typo-tolerant product-name matching, used ONLY when the
 * exact/substring name + keyword matching miss. Corrects small typos in the
 * customer's mention ("ataa" → "Atta", "suger" → "Sugar", "basmti" → "Basmati")
 * by token-level edit-distance matching (reusing the KB matcher's `fuzzyWordMatch`
 * — length-scaled OSA distance + a prefix rule) against each product's name +
 * keyword tokens. Deliberately strict so it can't fire the wrong product: EVERY
 * significant mention token must fuzzy-match a product token, and at least one
 * matched token must be >= 4 chars (a 2–3 char coincidence can't trigger it). No
 * embedding/AI — instant, and runs before the tier-2 semantic fallback.
 */
function fuzzyTier1<T extends { product_id: string; product_name: string }>(
  products: T[],
  keywordTokensByProduct: Map<string, string[]>,
  mention: string,
): T | null {
  const mTokens = fuzzyTokens(mention).filter(
    (t) => t.length >= 2 && !/^\d+$/.test(t),
  );
  if (mTokens.length === 0) return null;

  let best: T | null = null;
  let bestScore = 0;
  for (const p of products) {
    const cand = new Set<string>([
      ...fuzzyTokens(p.product_name),
      ...(keywordTokensByProduct.get(p.product_id) ?? []),
    ]);
    if (cand.size === 0) continue;
    const candList = [...cand];
    let matched = 0;
    let strong = false;
    for (const mt of mTokens) {
      // A typo correction keeps the first letter (suger→sugar, basmti→basmati);
      // without this "jeans" corrected to "beans" and matched a daal (NF-09).
      // Urdu letters that differ only by a dot / retroflex mark count as the same.
      const close = (ct: string) =>
        sameFirstLetter(ct, mt) && (ct === mt || fuzzyWordMatch(ct, mt) || fuzzyWordMatch(mt, ct));
      if (candList.some(close)) {
        matched += 1;
        if (mt.length >= 4) strong = true;
      }
    }
    // Accept only a near-exact correction: all mention tokens matched + one strong.
    if (matched === mTokens.length && strong) {
      // Prefer the closest (fewest candidate tokens = tightest product) on ties.
      const score = matched - cand.size * 1e-6;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
  }
  return best;
}

// Connector words that don't identify a product (EN / Roman Urdu / Urdu script).
const TIER1_FILLER = new Set([
  "of", "the", "for", "and", "a", "an", "ki", "ka", "ke", "kay", "aur", "or",
  "wala", "wali", "wale", "کی", "کا", "کے", "اور", "والا", "والی", "والے",
]);
/** Drop connector words; keep the original if that would leave nothing. */
function stripFiller(normalized: string): string {
  const kept = normalized.split(" ").filter((t) => t && !TIER1_FILLER.has(t));
  return kept.length ? kept.join(" ") : normalized;
}

// Descriptive words (colour / size / freshness) that never identify a product on
// their own, so they may accompany a partial name match ("purple t-shirt",
// "large kurta"). Anything beyond these must belong to the product.
const TIER1_DESCRIPTORS = new Set([
  "red", "blue", "green", "black", "white", "yellow", "pink", "purple", "orange",
  "brown", "grey", "gray", "maroon", "navy", "golden", "silver",
  "small", "medium", "large", "xl", "xxl", "s", "m", "l", "big", "fresh", "new",
  "lal", "laal", "neela", "hara", "kala", "kali", "safaid", "peela", "chota", "bara",
  "لال", "نیلا", "ہرا", "کالا", "کالی", "سفید", "پیلا", "چھوٹا", "بڑا", "تازہ",
]);

/**
 * Score how well one candidate phrase (a product name or one of its keywords,
 * both already normalizeText'd) fits the customer's mention. Whole-word only —
 * a phrase never matches INSIDE a word (so "ata" can't hit "tamatar", and "نمک"
 * can't hit "نمکین"). Bands, best first:
 *   1000  exact phrase
 *    500+ the mention contains the phrase as whole words ("chana dal" ⊇ "chana");
 *         +up to 100 for how much of the mention the phrase covers
 *    300+ the mention is a whole-word part of a longer phrase ("tea" ⊆ "black tea");
 *         +up to 100 for how much of the phrase the mention covers
 * A product-name hit gets +1 over an equal keyword hit (the retailer typed the name).
 */
function tier1PhraseScore(
  m: string,
  mTokens: number,
  mContentTokens: string[],
  productTokens: Set<string> | "any",
  k: string,
  viaName: boolean,
): number {
  if (!k) return 0;
  const bonus = viaName ? 1 : 0;
  if (k === m) return 1000 + bonus;
  const kTokens = k.split(" ");
  if (` ${m} `.includes(` ${k} `)) {
    // A partial phrase only counts if the mention's OTHER meaningful words also
    // belong to this product. Otherwise a generic keyword decides it wrongly:
    // "moong ki daal" via chana daal's bare "daal", "کپڑے دھونے کا پاؤڈر"
    // (washing powder) via a shirt's "کپڑے", "kids shalwar kameez" via the men's
    // suit. Those leftover words are what identify the product — leave it to the
    // fuzzy / semantic tiers when they point elsewhere.
    const inK = new Set(kTokens);
    const extra = mContentTokens.filter((t) => !inK.has(t) && !TIER1_DESCRIPTORS.has(t));
    if (productTokens !== "any" && !extra.every((t) => productTokens.has(t))) return 0;
    return 500 + 100 * (kTokens.length / mTokens) + bonus;
  }
  if (m.length >= 3 && ` ${k} `.includes(` ${m} `)) {
    // The retailer's own product name outranks the same word buried in another
    // product's longer keyword ("kurta" → Men's Kurta, not a kids' "kurta pajama").
    return 300 + 100 * (mTokens / kTokens.length) + (viaName ? 60 : 0);
  }
  return 0;
}

/**
 * Tier 1 — deterministic keyword/name match over the retailer's ACTIVE catalog.
 * Every product is SCORED against the mention over its name + Gemini-generated
 * keyword mappings (tier1PhraseScore) and the best one wins — not the first
 * product whose keyword happens to be a substring (SRS v1.2 NF-09: that picked
 * e.g. White Chickpeas for "chana dal" via the shared word "chana", and Tomatoes
 * for "ata" via "tam-ata-r"). If two products tie for the best score the mention
 * is genuinely ambiguous, so tier-1 returns null and the semantic tier (with its
 * accept / did-you-mean bands) decides. Only when nothing scores does the
 * typo-tolerant FUZZY fallback run. Fast, no embedding, carries most of the
 * Roman-Urdu load. Retailer-scoped throughout.
 */
async function tier1Match(retailerId: string, mention: string) {
  // Connector words are dropped on BOTH sides before comparing, so "masoor ki
  // daal" equals the keyword "masoor daal" and "khana pakane ka tel" contains
  // "pakane tel"-style keywords (Urdu ki/ka/ke placement varies freely).
  const m = stripFiller(normalizeText(mention));
  if (!m) return null;
  const mTokens = m.split(" ").length;
  const mContent = m.split(" ").filter((t) => t.length > 1);

  const products = await prisma.product.findMany({
    // Exclude variant children (parent_product_id != null) — the base noun must
    // resolve to the PARENT; the specific variant is then picked by resolveVariant.
    where: { retailer_id: retailerId, is_active: true, parent_product_id: null },
    select: variantAwareSelect,
  });
  const mappings = await prisma.productKeywordMapping.findMany({
    where: { retailer_id: retailerId },
    select: { product_id: true, keywords: true },
  });
  const keywordsById = new Map(
    mappings.map((mp) => [
      mp.product_id,
      Array.isArray(mp.keywords) ? (mp.keywords as unknown[]).map(String) : [],
    ]),
  );

  const scored = products
    .map((p) => {
      const phrases = [p.product_name, ...(keywordsById.get(p.product_id) ?? [])].map((s) =>
        stripFiller(normalizeText(s)),
      );
      // A variant parent's own resolver interprets the extra words (colour, size,
      // even an undeclared value → "not available in purple"), so any are allowed.
      const productTokens = p.is_variant_parent
        ? ("any" as const)
        : new Set(phrases.flatMap((ph) => ph.split(" ")));
      let score = tier1PhraseScore(m, mTokens, mContent, productTokens, phrases[0], true);
      for (const kw of phrases.slice(1)) {
        score = Math.max(score, tier1PhraseScore(m, mTokens, mContent, productTokens, kw, false));
      }
      return { p, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length > 0) {
    const tie = scored.length > 1 && Math.abs(scored[0].score - scored[1].score) < 1e-9;
    return tie ? null : scored[0].p;
  }

  // Typo-tolerant fallback (only active products, keyed to their keyword tokens).
  const kwTokensByProduct = new Map<string, string[]>();
  for (const p of products) {
    kwTokensByProduct.set(
      p.product_id,
      (keywordsById.get(p.product_id) ?? []).flatMap((k) => fuzzyTokens(k)),
    );
  }
  return fuzzyTier1(products, kwTokensByProduct, mention);
}

/**
 * (Re)build the retailer's FAISS index from its ACTIVE catalog (name +
 * description + keywords), then record the path + clear the stale flag. Node
 * owns the corpus/DB; the ai-service does the embedding + file I/O.
 */
export async function rebuildIndexForRetailer(retailerId: string) {
  const products = await prisma.product.findMany({
    // Variant children are excluded from the semantic corpus — the base noun must
    // land on the parent, which resolveVariant then narrows to a specific variant.
    where: { retailer_id: retailerId, is_active: true, parent_product_id: null },
    select: {
      product_id: true,
      product_name: true,
      description: true,
      variant_attributes: true,
    },
  });
  const mappings = await prisma.productKeywordMapping.findMany({
    where: { retailer_id: retailerId },
    select: { product_id: true, keywords: true },
  });
  const kwById = new Map(
    mappings.map((mm) => [
      mm.product_id,
      Array.isArray(mm.keywords) ? (mm.keywords as unknown[]).map(String) : [],
    ]),
  );

  const corpus = products.map((p) => ({
    product_id: p.product_id,
    // For a variant parent, fold its attribute values (e.g. Blue Red / S M L) into
    // the embedded text so "blue medium t-shirt" still lands on the parent.
    text: [
      p.product_name,
      p.description,
      ...(kwById.get(p.product_id) ?? []),
      ...attributeValueWords(p.variant_attributes),
    ].join(" "),
  }));

  const result = await rebuildSemanticIndex(retailerId, corpus);
  await prisma.productVectorIndex.upsert({
    where: { retailer_id: retailerId },
    update: {
      index_file_path: result.index_file_path,
      is_stale: false,
      is_corrupted: false,
      last_synced_at: new Date(),
    },
    create: {
      retailer_id: retailerId,
      index_file_path: result.index_file_path,
      is_stale: false,
      last_synced_at: new Date(),
    },
  });
  return result;
}

/** Rebuild the index lazily if it's missing, stale, or flagged corrupted. */
async function ensureIndexFresh(retailerId: string): Promise<void> {
  const idx = await prisma.productVectorIndex.findUnique({
    where: { retailer_id: retailerId },
  });
  if (!idx || idx.is_stale || idx.is_corrupted) {
    await rebuildIndexForRetailer(retailerId);
  }
}

async function semanticTop(retailerId: string, query: string, topN: number) {
  let res = await matchProductSemantic(retailerId, query, topN);
  if (!res.exists) {
    // Index file went missing after the freshness check — rebuild once and retry.
    await rebuildIndexForRetailer(retailerId);
    res = await matchProductSemantic(retailerId, query, topN);
  }
  return res.matches;
}

const defaultTranslator = (m: string) => translateMention(m).then((r) => r.english);
let mentionTranslator: (mention: string) => Promise<string> = defaultTranslator;

/**
 * Swap the P-7 translator — used only by the accuracy evaluation so translations
 * go through its paced, retrying, checkpointed Gemini wrapper (a silent
 * rate-limit fallback would understate NF-10). `null` restores the default.
 */
export function setMentionTranslator(fn: ((mention: string) => Promise<string>) | null) {
  mentionTranslator = fn ?? defaultTranslator;
}

export interface SemanticSearchResult {
  top: { product_id: string; score: number } | null;
  /** Ranked matches of whichever query won (original or English). */
  matches: { product_id: string; score: number }[];
  english: string | null;
  via: "original" | "english";
  /** Products found by either query, best score first. */
  candidates: { product_id: string; score: number }[];
}

/**
 * Tier 2 — semantic FAISS search (NF-10 / FR-42). The multilingual MiniLM model
 * scores correct Urdu-script and Roman-Urdu paraphrases too low, so the mention
 * is also translated to a short English product name by Gemini (P-7,
 * /translate-mention) and searched again; the higher top score wins. The two
 * thresholds are applied by the caller, unchanged. The translation runs in
 * parallel with the original search and is best-effort: a Gemini failure (quota,
 * 503) or an English text equal to the mention just keeps the original result.
 * Only reached when tier-1 found nothing, so it costs one Gemini call per
 * tier-2 lookup.
 */
export async function semanticSearch(
  retailerId: string,
  mention: string,
  topN = 3,
): Promise<SemanticSearchResult> {
  await ensureIndexFresh(retailerId);
  const [original, english] = await Promise.all([
    semanticTop(retailerId, mention, topN),
    mentionTranslator(mention)
      .then((s) => s.trim())
      .catch(() => ""),
  ]);
  const result: SemanticSearchResult = {
    top: original[0] ?? null,
    matches: original,
    english: english || null,
    via: "original",
    candidates: original,
  };
  if (english && english.toLowerCase() !== mention.trim().toLowerCase()) {
    const translated = await semanticTop(retailerId, english, topN).catch(() => []);
    if (translated[0] && (!result.top || translated[0].score > result.top.score)) {
      result.top = translated[0];
      result.matches = translated;
      result.via = "english";
    }
    const best = new Map<string, number>();
    for (const m of [...original, ...translated]) {
      best.set(m.product_id, Math.max(m.score, best.get(m.product_id) ?? -1));
    }
    result.candidates = [...best]
      .map(([product_id, score]) => ({ product_id, score }))
      .sort((a, b) => b.score - a.score);
  }
  return result;
}

export interface Tier2Decision {
  product_id: string | null;
  score: number | null;
  status: "matched" | "clarify" | "none";
  decided_by: "score" | "ai";
}

/** The original rule: the top score against the accept / clarify thresholds. */
export function decideByScore(r: SemanticSearchResult): Tier2Decision {
  const score = r.top?.score ?? null;
  const status =
    score === null || score < env.MATCH_CLARIFY_THRESHOLD
      ? "none"
      : score >= env.MATCH_ACCEPT_THRESHOLD
        ? "matched"
        : "clarify";
  return { product_id: r.top?.product_id ?? null, score, status, decided_by: "score" };
}

let productChooser: typeof chooseProduct = chooseProduct;

/** Swap the P-8 chooser (tests and the accuracy evaluation). `null` restores it. */
export function setProductChooser(fn: typeof chooseProduct | null) {
  productChooser = fn ?? chooseProduct;
}

// How many products each search contributes to the choice.
const CHOICE_TOP_N = 10;

/**
 * P-8 (NF-10): Gemini picks the product the mention means from the closest matches.
 * Sure → matched, unsure → clarify ("did you mean X?"), not in the list → none.
 * Best-effort: on any failure the score thresholds decide, as before.
 */
export async function decideByChoice(
  retailerId: string,
  mention: string,
  r: SemanticSearchResult,
): Promise<Tier2Decision> {
  try {
    const products = await prisma.product.findMany({
      where: {
        retailer_id: retailerId,
        is_active: true,
        product_id: { in: r.candidates.map((c) => c.product_id) },
      },
      select: { product_id: true, product_name: true, category: true, description: true },
    });
    const byId = new Map(products.map((p) => [p.product_id, p]));
    const listed = r.candidates.filter((c) => byId.has(c.product_id));
    if (listed.length === 0) return decideByScore(r);

    const { choice, confidence } = await productChooser(
      mention,
      listed.map((c) => {
        const p = byId.get(c.product_id)!;
        return {
          product_name: p.product_name,
          category: p.category ?? "",
          description: p.description ?? "",
        };
      }),
    );
    if (choice === 0) {
      return { product_id: null, score: r.top?.score ?? null, status: "none", decided_by: "ai" };
    }
    const picked = listed[choice - 1];
    if (!picked) return decideByScore(r);
    return {
      ...picked,
      status: confidence === "high" ? "matched" : "clarify",
      decided_by: "ai",
    };
  } catch {
    return decideByScore(r);
  }
}

/** Tier 2 — semantic search, then Gemini's choice when enabled, else the score. */
async function tier2Match(retailerId: string, mention: string): Promise<Tier2Decision> {
  if (!env.MATCH_AI_CHOICE) return decideByScore(await semanticSearch(retailerId, mention));
  const found = await semanticSearch(retailerId, mention, CHOICE_TOP_N);
  return decideByChoice(retailerId, mention, found);
}

// ---------------------------------------------------------------------------
// Product variants (Module 4) — deterministic variant resolution
// ---------------------------------------------------------------------------

type StoredAttribute = { name: string; values: string[] };

/** Reads a product's `variant_attributes` JSON back as a typed array. */
function parseVariantAttributes(json: unknown): StoredAttribute[] {
  if (!Array.isArray(json)) return [];
  return json
    .filter(
      (a): a is StoredAttribute =>
        typeof a === "object" &&
        a !== null &&
        typeof (a as StoredAttribute).name === "string" &&
        Array.isArray((a as StoredAttribute).values),
    )
    .map((a) => ({ name: a.name, values: a.values.map(String) }));
}

/** Flat list of all declared attribute values (for enriching the embed text). */
function attributeValueWords(json: unknown): string[] {
  return parseVariantAttributes(json).flatMap((a) => a.values);
}

// Clothing/shoe size synonyms so "medium" ↔ "M", "large" ↔ "L", etc. resolve.
const SIZE_ALIASES: Record<string, string[]> = {
  xs: ["xs", "extra small", "xsmall"],
  s: ["s", "small", "sm"],
  m: ["m", "medium", "med"],
  l: ["l", "large", "lg", "lrg"],
  xl: ["xl", "extra large", "xlarge"],
  xxl: ["xxl", "2xl", "double xl"],
  xxxl: ["xxxl", "3xl"],
};

/** All the surface forms a declared value can appear as in customer text. */
function expandAliases(value: string): string[] {
  const n = norm(value);
  for (const [key, forms] of Object.entries(SIZE_ALIASES)) {
    if (key === n || forms.includes(n)) return [...new Set([n, key, ...forms])];
  }
  return [n];
}

/** Does `value` appear in the customer's text (token-exact, with size aliases and
 *  a light fuzzy fallback for longer color words like "gren" → "green")? */
function valueMatchesText(value: string, tokens: Set<string>, fullText: string): boolean {
  for (const alias of expandAliases(value)) {
    if (alias.includes(" ")) {
      if (fullText.includes(alias)) return true;
    } else if (tokens.has(alias)) {
      return true;
    }
  }
  const n = norm(value);
  if (!n.includes(" ") && n.length >= 4) {
    for (const t of tokens) {
      if (t.length >= 4 && (fuzzyWordMatch(n, t) || fuzzyWordMatch(t, n))) return true;
    }
  }
  return false;
}

const PACK_SIZE_SUFFIX = /\s+\d+(\.\d+)?\s*(kg|g|gm|l|ltr|ml|pcs?|pack)s?$/i;

/** Active base products with every phrase they can be called by (name + keywords). */
async function productPhrases(retailerId: string) {
  const products = await prisma.product.findMany({
    where: { retailer_id: retailerId, is_active: true, parent_product_id: null },
    select: {
      product_id: true,
      product_name: true,
      unit: true,
      pack_size: true,
      variant_attributes: true,
      keyword_mapping: { select: { keywords: true } },
    },
  });
  return products.map((p) => {
    const kws = p.keyword_mapping?.keywords;
    // What the shop calls it: the full name, and without a pack size ("Atta 5kg" → "atta").
    const names = [p.product_name, p.product_name.replace(PACK_SIZE_SUFFIX, "")]
      .map((s) => stripFiller(normalizeText(s)))
      .filter(Boolean);
    const phrases = [...names, ...(Array.isArray(kws) ? (kws as unknown[]).map(String) : [])]
      .map((s) => stripFiller(normalizeText(s)))
      .filter(Boolean);
    return { ...p, names, phrases };
  });
}

/** Whole-phrase hit that says more than a colour/size ("black", "free size"). */
function phraseNamed(full: string, phrase: string): boolean {
  return (
    phrase.split(" ").some((t) => t.length >= 3 && !TIER1_DESCRIPTORS.has(t)) &&
    full.includes(` ${phrase} `)
  );
}

/**
 * Does the text name a product OTHER than `parentId`? Used while an availability
 * question about one product is open, so "do you have a medium t-shirt?" isn't read
 * as "medium" for the kurti asked about before. Phrases the open product shares and
 * its own variant values are ignored.
 */
export async function namesAnotherProduct(
  retailerId: string,
  text: string,
  parentId: string,
): Promise<boolean> {
  const full = ` ${stripFiller(normalizeText(text))} `;
  const products = await productPhrases(retailerId);
  const open = products.find((p) => p.product_id === parentId);
  const ignored = new Set(
    open
      ? [...open.phrases, ...attributeValueWords(open.variant_attributes).map(normalizeText)]
      : [],
  );
  return products.some(
    (p) =>
      p.product_id !== parentId &&
      p.phrases.some((ph) => !ignored.has(ph) && phraseNamed(full, ph)),
  );
}

/**
 * The catalog products a message names outright, each with the phrase that named it
 * (longest wins). A keyword several products share ("suit") identifies none of them,
 * unless it is one product's own name. Only when nothing is named exactly does a
 * near-miss on a one-word name count ("kurta" → Kurti). Used when the AI is down.
 */
export async function productsNamedIn(
  retailerId: string,
  text: string,
): Promise<{ product_name: string; phrase: string }[]> {
  const full = ` ${normalizeText(text)} `;
  const products = await productPhrases(retailerId);
  const hits = products
    .map((p) => {
      const phrase = p.phrases
        .filter((ph) => {
          if (!phraseNamed(full, ph)) return false;
          if (p.names.includes(ph)) return true;
          return !products.some((o) => o.product_id !== p.product_id && o.phrases.includes(ph));
        })
        .sort((a, b) => b.length - a.length)[0];
      return phrase ? { product_name: p.product_name, phrase } : null;
    })
    .filter((h): h is { product_name: string; phrase: string } => h !== null);
  if (hits.length === 0) {
    const tokens = full.split(" ").filter((t) => t.length >= 5 && !TIER1_DESCRIPTORS.has(t));
    const near = products.flatMap((p) => {
      const name = p.names.find((n) => n.length >= 5 && !n.includes(" "));
      const token = name && tokens.find((t) => fuzzyWordMatch(name, t));
      return token ? [{ product_name: p.product_name, phrase: token }] : [];
    });
    return near.length === 1 ? near : [];
  }
  // "lawn suit" (one product) also contains "lawn" (another's keyword) → keep the longer.
  return hits.filter(
    (h) => !hits.some((o) => o !== h && o.phrase !== h.phrase && ` ${o.phrase} `.includes(` ${h.phrase} `)),
  );
}

/** Scans free text against the declared axes, returning the value detected on
 *  each axis it can pin (longer/more-specific values win on an axis). */
function detectVariantValues(
  attributes: StoredAttribute[],
  text: string,
): Record<string, string> {
  const full = normalizeText(text);
  const tokens = new Set(full.split(" ").filter(Boolean));
  const out: Record<string, string> = {};
  for (const axis of attributes) {
    const bySpecificity = [...axis.values].sort((a, b) => b.length - a.length);
    for (const v of bySpecificity) {
      if (valueMatchesText(v, tokens, full)) {
        out[axis.name] = v;
        break;
      }
    }
  }
  return out;
}

/** The colours/sizes a text mentions, out of the ones this product comes in. */
export function variantValuesIn(variantAttributes: unknown, text: string): Record<string, string> {
  return detectVariantValues(parseVariantAttributes(variantAttributes), text);
}

const FOLLOW_UP_FILLER = new Set([
  ...TIER1_FILLER,
  "one", "ones", "piece", "pcs", "pc", "item", "it", "that", "same", "another", "more", "also",
  "too", "bhi", "color", "colour", "rang", "size", "in", "shade",
]);

/**
 * "the blue one in small", said right after a T-shirt was discussed: when `mention`
 * holds only colours/sizes and words like "one", returns the T-shirt's BASE product
 * and the values found in `text`. null when the product has no variants, the mention
 * names something else, or no colour/size was said ("one more" = the same again).
 * `hasTerms` = the AI saw a describing word, even one this product doesn't come in.
 */
export async function variantFollowUp(
  retailerId: string,
  productId: string,
  mention: string,
  text: string,
  hasTerms: boolean,
): Promise<{ parent_name: string; values: string[] } | null> {
  const row = await prisma.product.findFirst({
    where: { product_id: productId, retailer_id: retailerId, is_active: true },
    select: {
      product_name: true,
      is_variant_parent: true,
      variant_attributes: true,
      parent: { select: { product_name: true, is_active: true, variant_attributes: true } },
    },
  });
  const base = row?.is_variant_parent ? row : row?.parent?.is_active ? row.parent : null;
  if (!base) return null;
  const attributes = parseVariantAttributes(base.variant_attributes);
  const allValues = attributes.flatMap((a) => a.values);

  const tokens = normalizeText(mention).split(" ").filter(Boolean);
  const described = tokens.filter(
    (t) =>
      TIER1_DESCRIPTORS.has(t) ||
      allValues.some((v) => valueMatchesText(v, new Set([t]), ` ${t} `)),
  );
  const rest = tokens.filter((t) => !described.includes(t));
  if (!rest.every((t) => FOLLOW_UP_FILLER.has(t) || /^\d+$/.test(t))) return null;

  const values = Object.values(detectVariantValues(attributes, text));
  if (values.length === 0 && described.length === 0 && !hasTerms) return null;
  return { parent_name: base.product_name, values };
}

/** True when a child's stored values satisfy every detected axis value. */
function childMatchesDetected(
  childValues: Record<string, unknown>,
  detected: Record<string, string>,
): boolean {
  for (const [axis, val] of Object.entries(detected)) {
    if (norm(String(childValues[axis] ?? "")) !== norm(val)) return false;
  }
  return true;
}

/**
 * Resolves a variant PARENT down to a concrete variant using the customer's text
 * (+ any NER-extracted attribute terms) against the declared axes. Deterministic
 * and quota-free — the attribute vocabulary is a finite retailer-declared set.
 *  - exactly one candidate → a normal "matched" MentionMatch on that child.
 *  - zero or many → "needs_variant" carrying what's still needed / available.
 * `priorValues` carries values already pinned on earlier turns (the pending flow).
 */
export async function resolveVariant(params: {
  retailerId: string;
  parentId: string;
  mention: string;
  quantity: number;
  unit?: string | null;
  text: string;
  attributeTerms?: string[];
  priorValues?: Record<string, string>;
}): Promise<MentionMatch> {
  const {
    retailerId,
    parentId,
    mention,
    quantity,
    unit = null,
    text,
    attributeTerms = [],
    priorValues = {},
  } = params;

  const parent = await prisma.product.findFirst({
    where: {
      product_id: parentId,
      retailer_id: retailerId,
      is_active: true,
      is_variant_parent: true,
    },
    select: { product_id: true, product_name: true, variant_attributes: true },
  });
  if (!parent) {
    return { mention, quantity, status: "none", tier: null, score: null, product: null };
  }

  const attributes = parseVariantAttributes(parent.variant_attributes);
  const children = await prisma.product.findMany({
    where: { parent_product_id: parentId, retailer_id: retailerId, is_active: true },
    select: variantAwareSelect,
  });

  const detected = {
    ...priorValues,
    ...detectVariantValues(attributes, `${text} ${attributeTerms.join(" ")}`),
  };
  const candidates = children.filter((c) =>
    childMatchesDetected((c.variant_values ?? {}) as Record<string, unknown>, detected),
  );

  if (candidates.length === 1) {
    const matched = toMatched(candidates[0]!);
    return withFulfillment(
      { mention, quantity, status: "matched", tier: 1, score: null, product: matched },
      matched,
      quantity,
      unit,
    );
  }

  // 0 or >1 — build the clarify context. Options come from the remaining
  // candidates (what's genuinely still available); when the detected combo
  // matches nothing, fall back to the full option space so we can list it.
  const pool = candidates.length > 0 ? candidates : children;
  const missingAxes = attributes.map((a) => a.name).filter((a) => !(a in detected));
  const axesToOffer = missingAxes.length > 0 ? missingAxes : attributes.map((a) => a.name);
  const options: Record<string, string[]> = {};
  for (const axis of axesToOffer) {
    const vals = new Set<string>();
    for (const c of pool) {
      const v = (c.variant_values as Record<string, unknown> | null)?.[axis];
      if (v != null && String(v) !== "") vals.add(String(v));
    }
    options[axis] = [...vals];
  }

  return {
    mention,
    quantity,
    status: "needs_variant",
    tier: null,
    score: null,
    product: null,
    variant_context: {
      parent_product_id: parent.product_id,
      parent_name: parent.product_name,
      detected_values: detected,
      missing_axes: axesToOffer,
      options,
      candidate_count: candidates.length,
    },
  };
}

/**
 * Two-tier match of one product mention: tier-1 keyword (accept immediately),
 * else tier-2 semantic with the 3-band cosine threshold
 * (accept / clarify / none). Always retailer-scoped — a tier-2 product_id is
 * re-verified as owned + active before being returned. When the resolved product
 * is a variant PARENT, the specific variant is picked by resolveVariant using the
 * mention text + any NER-supplied attribute terms (Module 4).
 */
export async function matchMention(
  retailerId: string,
  mention: string,
  quantity: number,
  unit?: string | null,
  attributeTerms?: string[],
): Promise<MentionMatch> {
  const t1 = await tier1Match(retailerId, mention);
  if (t1) {
    if (t1.is_variant_parent) {
      return resolveVariant({
        retailerId,
        parentId: t1.product_id,
        mention,
        quantity,
        unit,
        text: mention,
        attributeTerms,
      });
    }
    const product = toMatched(t1);
    return withFulfillment(
      { mention, quantity, status: "matched", tier: 1, score: null, product },
      product,
      quantity,
      unit ?? null,
    );
  }

  const top = await tier2Match(retailerId, mention);
  const status = top.status;
  if (status === "none" || !top.product_id) {
    return { mention, quantity, status: "none", tier: 2, score: top.score, product: null };
  }

  const product = await prisma.product.findFirst({
    where: { product_id: top.product_id, retailer_id: retailerId, is_active: true },
    select: variantAwareSelect,
  });
  if (!product) {
    // Index drifted from the catalog (product deactivated/deleted) — treat as none.
    return { mention, quantity, status: "none", tier: 2, score: top.score, product: null };
  }

  if (product.is_variant_parent && status === "matched") {
    return resolveVariant({
      retailerId,
      parentId: product.product_id,
      mention,
      quantity,
      unit,
      text: mention,
      attributeTerms,
    });
  }

  const matched = toMatched(product);
  // A "clarify" match is only a suggestion ("did you mean X?") — don't commit to a
  // unit/quantity reconciliation until the customer confirms the product.
  if (status === "clarify") {
    return { mention, quantity, status, tier: 2, score: top.score, product: matched };
  }
  return withFulfillment(
    { mention, quantity, status, tier: 2, score: top.score, product: matched },
    matched,
    quantity,
    unit ?? null,
  );
}

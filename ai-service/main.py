"""
Tijara AI service (Module 5, Phase A).

FastAPI microservice that the Node/Express backend talks to over HTTP for
AI-dependent work. Phase A only proves the plumbing:

  * GET  /health          - liveness check, no external calls.
  * POST /generate-reply  - sends a plain message to Gemini and returns the
                            reply. This exists purely to confirm the Gemini
                            connection works. It is NOT real conversation
                            logic (no session, no NER, no intent) yet.

Run locally (from the ai-service/ directory):
    uvicorn main:app --reload --port 8000
"""

import base64
import json as _json
import os
import re
import time

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

import semantic  # tier-2 FAISS matching (heavy imports are lazy inside it)
import vendors  # Module 3 FE-6 vendor-recommendation justification (no heavy imports)

# Load ai-service/.env regardless of the process's working directory.
load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))

# Pinned to a concrete model version (SRS v1.2 OE-6 / CON-4), NOT a "-latest"
# alias, so behaviour and accuracy figures stay reproducible. gemini-3.5-flash-lite
# is multimodal (text + vision) and fits the free-tier quota. Override with
# GEMINI_MODEL / VISION_MODEL in .env.
DEFAULT_MODEL = "gemini-3.5-flash-lite"

app = FastAPI(title="Tijara AI Service", version="0.1.0")

# The Gemini client is created lazily on first use so the service (and /health)
# still starts even when GEMINI_API_KEY is missing — matching how the backend
# treats optional integrations.
_genai_client = None


def get_gemini_client():
    """Return a cached google-genai client, or raise 503 if unconfigured."""
    global _genai_client
    if _genai_client is not None:
        return _genai_client

    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not set. Add it to ai-service/.env.",
        )

    # Imported here so a missing package surfaces only when Gemini is actually
    # used, not at import time / on /health.
    from google import genai

    _genai_client = genai.Client(api_key=api_key)
    return _genai_client


class GenerateReplyRequest(BaseModel):
    message: str = Field(..., min_length=1, description="Plain-text user message.")
    # Retailer business context (name, city, operating hours) so the model can
    # answer shop-specific questions from real facts instead of improvising.
    context: str = ""


class GenerateReplyResponse(BaseModel):
    reply: str
    model: str


def _stub_enabled() -> bool:
    return os.getenv("AI_STUB_MODE", "").lower() in ("1", "true", "yes")


# Waits between attempts when Gemini is briefly overloaded (seconds).
_OVERLOAD_RETRY_WAITS = (0.6, 1.5)


def _generate_with_retry(client, **kwargs):
    """
    generate_content, retried when Gemini answers 500/503 ("high demand"), which
    usually clears within a second or two. Quota errors (429) are NOT retried: that
    would only burn more of the same quota.
    """
    for wait in (*_OVERLOAD_RETRY_WAITS, None):
        try:
            return client.models.generate_content(**kwargs)
        except Exception as exc:  # noqa: BLE001 - re-raised unless it is an overload
            if wait is None or getattr(exc, "code", None) not in (500, 503):
                raise
            time.sleep(wait)


def _gemini_json(prompt: str) -> dict:
    """Call Gemini in JSON mode and parse the response into a dict."""
    from google.genai import types

    client = get_gemini_client()
    model = os.getenv("GEMINI_MODEL", DEFAULT_MODEL)
    try:
        response = _generate_with_retry(
            client,
            model=model,
            contents=prompt,
            config=types.GenerateContentConfig(response_mime_type="application/json"),
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Gemini request failed: {exc}") from exc

    raw = (response.text or "").strip()
    try:
        parsed = _json.loads(raw)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=502, detail=f"Gemini returned non-JSON: {raw[:200]}"
        ) from exc
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=502, detail="Gemini JSON was not an object.")
    return parsed


@app.get("/health")
def health():
    """Liveness probe. Reports whether a Gemini key is configured (never the key)."""
    return {
        "status": "ok",
        "service": "ai-service",
        "gemini_configured": bool(os.getenv("GEMINI_API_KEY")),
    }


@app.post("/generate-reply", response_model=GenerateReplyResponse)
def generate_reply(body: GenerateReplyRequest):
    """
    Send `message` to Gemini with a minimal prompt and return the reply.
    Connection smoke test only — real order-processing logic comes later.

    Module 5 Phase B: set AI_STUB_MODE=true to return a deterministic canned
    reply WITHOUT calling Gemini, so the backend's message-processing loop can be
    exercised offline (and in tests) without burning quota. Default off, so the
    Phase A real-Gemini path is unchanged.
    """
    if os.getenv("AI_STUB_MODE", "").lower() in ("1", "true", "yes"):
        # Offline/quota-safe fallback. A warm, on-brand shop reply (not a visible
        # "stub" string) that also nudges the customer toward placing an order, so
        # non-order messages still read naturally in a demo.
        low = body.message.lower()
        if any(g in low for g in ("salam", "assalam", "aoa", "hello", "hi", "hey")):
            reply = ("Wassalam! 😊 Welcome to our shop. Tell me what you'd like to "
                     "order — e.g. \"2 kg sugar and 1 cooking oil\" — and I'll get it ready.")
        else:
            reply = ("Thanks for your message! 😊 You can send me your order any time "
                     "(e.g. \"2 kg sugar and 1 oil\") and I'll prepare it for you.")
        return GenerateReplyResponse(reply=reply, model="stub")

    client = get_gemini_client()
    model = os.getenv("GEMINI_MODEL", DEFAULT_MODEL)

    # Use the retailer's real business context when provided, so shop-specific
    # questions (hours, location, contact) are answered from facts, never invented.
    base = body.context.strip() or "You are a helpful assistant for a Pakistani retail shop."
    prompt = (
        f"{base}\n\n"
        "Reply briefly and politely to the customer's message. If they ask about "
        "shop details (hours, location, contact), use ONLY the facts given above — "
        "never invent hours, an address, or a phone number.\n\n"
        f"Customer message: {body.message}"
    )

    try:
        response = _generate_with_retry(client, model=model, contents=prompt)
    except Exception as exc:  # noqa: BLE001 - surface any SDK/network error as 502
        raise HTTPException(
            status_code=502,
            detail=f"Gemini request failed: {exc}",
        ) from exc

    reply = (response.text or "").strip()
    if not reply:
        raise HTTPException(status_code=502, detail="Gemini returned an empty response.")

    return GenerateReplyResponse(reply=reply, model=model)


# ---------------------------------------------------------------------------
# Module 5 Phase C — keyword generation, NER/intent, tier-2 semantic matching
# ---------------------------------------------------------------------------


class GenerateKeywordsRequest(BaseModel):
    product_name: str = Field(..., min_length=1)
    description: str = ""
    # FE-2: keyword/synonym generation uses name, CATEGORY, and description.
    category: str = ""


class GenerateKeywordsResponse(BaseModel):
    keywords: list[str]
    language: str


@app.post("/generate-keywords", response_model=GenerateKeywordsResponse)
def generate_keywords(body: GenerateKeywordsRequest):
    """
    Gemini-generate search keywords/synonyms for a product in English, Urdu
    (script), and Roman Urdu, plus likely misspellings, so tier-1 keyword
    matching can catch many phrasings. AI_STUB_MODE returns tokenized fallbacks.
    """
    if _stub_enabled():
        toks = [
            t.lower()
            for t in re.split(r"\W+", f"{body.product_name} {body.category} {body.description}")
            if t
        ]
        return GenerateKeywordsResponse(
            keywords=list(dict.fromkeys(toks)), language="stub"
        )

    # Deliberately NO example product words in this prompt: an earlier version said
    # "for eggs include 'انڈے'", and the model copied انڈے into unrelated products
    # (onions, a lawn suit), which made tier-1 match the wrong product (SRS NF-09).
    prompt = (
        "You generate search keywords for ONE product sold in a Pakistani retail shop, "
        "so the shop's assistant can recognise the product however a customer names it "
        "in English, Urdu script or Roman Urdu (Urdu written in Latin letters).\n"
        "Return JSON only, in this shape:\n"
        '{"english": [string], "urdu_script": [string], "roman_urdu": [string], '
        '"misspellings": [string]}\n'
        "Rules:\n"
        "1. Every keyword must refer to THIS product only. Never include a word for a "
        "different item, even a related one.\n"
        "2. urdu_script: 3-6 entries written in correct, standard Urdu spelling, the way "
        "a Pakistani shopkeeper writes it on a shopping list. The FIRST entry must be the "
        "everyday Urdu name of the item. Use the right letters (for example aspirated "
        "letters with ھ, and ک / گ / خ correctly). Do not invent spellings.\n"
        "3. roman_urdu: 3-6 common Roman Urdu spellings of the everyday Urdu name.\n"
        "4. english: 2-5 entries - the name customers use plus close synonyms.\n"
        "5. misspellings: 2-4 likely typos of the English or Roman Urdu name.\n"
        "6. Always include the everyday name customers use for exactly this item, in "
        "all three forms, even if that word is short or common. Apart from that, do "
        "NOT output a bare category word that would also describe other products in "
        "the shop (such as a word meaning lentils, clothes, suit, shoes or vegetables "
        "when this item is one specific kind); keep the word that tells this product "
        "apart, e.g. its variety, colour, material or who it is for.\n"
        "7. Lowercase Latin text, no duplicates, no sizes or brand names unless they are "
        "how customers ask for it.\n\n"
        f"Product name: {body.product_name}\n"
        f"Category: {body.category}\n"
        f"Description: {body.description}"
    )
    data = _gemini_json(prompt)
    raw: list = []
    for field in ("english", "urdu_script", "roman_urdu", "misspellings", "keywords"):
        val = data.get(field) or []
        if isinstance(val, list):
            raw.extend(val)
    kws = [str(k).strip().lower() for k in raw if str(k).strip()]
    return GenerateKeywordsResponse(
        keywords=list(dict.fromkeys(kws)),
        language="multilingual",
    )


class ExtractIntentRequest(BaseModel):
    message: str = Field(..., min_length=1)
    # Module 5 Phase D: when a draft is awaiting confirmation, classify the reply
    # into draft-reply intents (CONFIRM/REJECT/CANCEL/MODIFY) on the SAME Gemini
    # surface instead of a separate classifier — one prompt, less drift.
    awaiting_confirmation: bool = False


class OrderItem(BaseModel):
    product_mention: str
    quantity: float = 1
    # Module 5 unit-aware ordering: the measurement unit the customer stated
    # (kg, g, liter, ml, piece, dozen, …) or "" when they gave a bare number.
    unit: str = ""
    # Module 4 product variants: descriptive modifiers that pick a variant of a
    # base product (color / size / material / karat …), e.g. ["blue", "medium"].
    # Empty when the customer named no variant attributes.
    attribute_terms: list[str] = []


class ExtractIntentResponse(BaseModel):
    intent: str
    items: list[OrderItem]


VALID_INTENTS = {"ORDER", "AVAILABILITY", "QUESTION", "GREETING", "COMPLAINT", "OTHER"}
VALID_DRAFT_REPLY_INTENTS = {"CONFIRM", "REJECT", "CANCEL", "MODIFY", "OTHER"}

# Phrases that signal a customer is ASKING about a product (availability / price)
# rather than ordering it — used by the offline stub classifier.
_AVAIL_MARKERS = (
    "in stock", "do you have", "do u have", "have any", "got any",
    "is there any", "available", "availability", "milega", "milay ga",
    "stock hai", "hai kya", "price", "how much", "kitne ka", "kitna hai",
)
# Question stopwords stripped when recovering a product mention from an
# availability question in the stub (e.g. "is rice available" -> "rice").
_Q_STOP = {
    "is", "are", "am", "the", "a", "an", "any", "you", "u", "your", "do",
    "does", "did", "have", "has", "there", "got", "kya", "koi", "aap", "hai",
    "of", "some", "please", "plz",
}


# Filler/connector words to strip from a captured product mention so the stub NER
# yields clean names ("sugar", not "sugar and" / "cooking oil chahiye").
_STUB_FILLER = {
    "and", "aur", "&", "plus", "also", "chahiye", "chaiye", "chahie", "chaie",
    "chahye", "please", "plz", "do", "de", "dedo", "dena", "dedena", "hai",
    "hain", "ka", "ki", "ke", "ko", "mujhe", "want", "need", "give", "me",
    "the", "some", "of", "kuch", "ek", "aik",
}


def _clean_mention(name: str) -> str:
    """Trim connectors/filler from a captured mention (stub NER only)."""
    words = name.strip().split()
    cut = []
    for w in words:
        if w.lower() in ("and", "aur", "&", "plus", ",", "+"):
            break  # a connector starts the next item — stop here
        cut.append(w)
    while cut and cut[-1].lower() in _STUB_FILLER:
        cut.pop()
    while cut and cut[0].lower() in _STUB_FILLER:
        cut.pop(0)
    return " ".join(cut).strip()


# Measurement units the stub NER recognizes (longest-first within each family so
# alternation prefers "kilograms" over "kg", "ml" over "l", etc.). The trailing
# \b in the pattern stops "l" from matching inside "lemon".
_UNIT_RE = (
    r"kilograms|kilogram|kilos|kilo|kgs|kg|grams|gram|gms|gm|mg|g|"
    r"millilitres|milliliters|millilitre|milliliter|litres|liters|litre|liter|ltr|ml|l|"
    r"pieces|piece|pcs|pc|packets|packet|packs|pack|dozens|dozen|bottles|bottle|units|unit"
)


def _extract_pairs(message: str) -> list[OrderItem]:
    """Pull {quantity, unit, product} triples from free text (shared by ORDER +
    AVAILABILITY stubs). unit is "" when the customer gave a bare number."""
    pairs = re.findall(
        rf"(\d+(?:\.\d+)?)\s*(?:({_UNIT_RE})\b)?\s*(?:of\s+)?([A-Za-z؀-ۿ][A-Za-z؀-ۿ ]*)",
        message,
        flags=re.IGNORECASE,
    )
    items: list[OrderItem] = []
    for q, unit, name in pairs:
        mention = _clean_mention(name)
        if mention:
            items.append(
                OrderItem(product_mention=mention, quantity=float(q), unit=(unit or "").lower())
            )
    return items


def _stub_intent(message: str) -> ExtractIntentResponse:
    """Deterministic rule-based intent for offline dev (AI_STUB_MODE)."""
    low = message.lower()
    if any(g in low for g in ("hello", "hi ", "salam", "assalam", "aoa")) and not re.search(
        r"\d", low
    ):
        return ExtractIntentResponse(intent="GREETING", items=[])

    # Availability/price question (asking, not ordering). Checked before ORDER so
    # "do you have 2 kg rice?" reads as an availability question, not an order.
    if any(m in low for m in _AVAIL_MARKERS):
        items = _extract_pairs(message)
        if not items:
            stripped = message
            for m in _AVAIL_MARKERS:
                stripped = re.sub(re.escape(m), " ", stripped, flags=re.IGNORECASE)
            toks = [t for t in re.split(r"\W+", stripped) if t and t.lower() not in _Q_STOP]
            mention = " ".join(toks).strip()
            if mention:
                items = [OrderItem(product_mention=mention, quantity=1)]
        if items:
            return ExtractIntentResponse(intent="AVAILABILITY", items=items)

    items = _extract_pairs(message)
    if items:
        return ExtractIntentResponse(intent="ORDER", items=items)
    if "?" in message:
        return ExtractIntentResponse(intent="QUESTION", items=[])
    return ExtractIntentResponse(intent="OTHER", items=[])


def _stub_draft_reply(message: str) -> ExtractIntentResponse:
    """Deterministic draft-reply classification for offline dev (AI_STUB_MODE).
    Recognizes English, Roman-Urdu, and common Urdu-script yes/no tokens; real
    Gemini handles the long tail."""
    low = message.lower()
    # Urdu-script yes/no tokens (case has no effect on Urdu, but keep them explicit).
    cancel_ur = ("نہیں", "منسوخ", "رہنے")
    confirm_ur = ("ہاں", "جی", "ٹھیک")
    # Check negations/cancel first so they win over any incidental token.
    if any(w in low for w in ("nahi", "cancel", "reject", "rehne", "no ", "nope")) or low.strip() in ("no", "n") or any(w in message for w in cancel_ur):
        return ExtractIntentResponse(intent="CANCEL", items=[])
    if any(w in low for w in ("yes", "haan", "han", "ji", "theek", "thik", "ok", "okay", "confirm", "acha", "done")) or any(w in message for w in confirm_ur):
        return ExtractIntentResponse(intent="CONFIRM", items=[])
    if re.search(r"\d", low) or any(w in low for w in ("add", "karo", "kardo", "change", "badlo", "aur", "modify")):
        # Reuse the ORDER extractor to pull the new desired items.
        return ExtractIntentResponse(intent="MODIFY", items=_stub_intent(message).items)
    return ExtractIntentResponse(intent="OTHER", items=[])


def _parse_items(data: dict) -> list[OrderItem]:
    items: list[OrderItem] = []
    for it in data.get("items") or []:
        mention = str(it.get("product_mention", "")).strip()
        if not mention:
            continue
        try:
            qty = float(it.get("quantity", 1) or 1)
        except (TypeError, ValueError):
            qty = 1
        unit = str(it.get("unit", "") or "").strip().lower()
        raw_attrs = it.get("attribute_terms") or []
        attrs = (
            [str(a).strip() for a in raw_attrs if str(a).strip()]
            if isinstance(raw_attrs, list)
            else []
        )
        items.append(
            OrderItem(
                product_mention=mention,
                quantity=qty if qty > 0 else 1,
                unit=unit,
                attribute_terms=attrs,
            )
        )
    return items


@app.post("/extract-order-intent", response_model=ExtractIntentResponse)
def extract_order_intent(body: ExtractIntentRequest):
    """
    Two modes. Default: classify intent (ORDER / QUESTION / GREETING / COMPLAINT /
    OTHER) and, for ORDERs, extract {product_mention, quantity} pairs. With
    awaiting_confirmation=true (Phase D): classify a reply to a pending draft into
    CONFIRM / REJECT / CANCEL / MODIFY / OTHER (items carry the new order on
    MODIFY). Handles English, Urdu, Roman Urdu. Structured JSON out. AI_STUB_MODE
    uses rule-based stubs.
    """
    if body.awaiting_confirmation:
        if _stub_enabled():
            return _stub_draft_reply(body.message)
        prompt = (
            "A customer has an order draft awaiting confirmation. Classify their reply.\n"
            'Return JSON only: {"intent": one of [CONFIRM, REJECT, CANCEL, MODIFY, OTHER], '
            '"items": [{"product_mention": string, "quantity": number}]}.\n'
            "CONFIRM = agree/accept (yes, haan, ji, theek hai, ok). "
            "REJECT or CANCEL = decline or cancel (no, nahi, cancel, rehne do). "
            "MODIFY = change quantities or add/remove products; put the NEW desired items in "
            '`items` (e.g. "make it 3", "aur 2 rice add karo"). OTHER = anything else. '
            "Handle English, Urdu, and Roman Urdu.\n\n"
            f"Message: {body.message}"
        )
        data = _gemini_json(prompt)
        intent = str(data.get("intent", "OTHER")).upper()
        if intent not in VALID_DRAFT_REPLY_INTENTS:
            intent = "OTHER"
        items = _parse_items(data) if intent == "MODIFY" else []
        return ExtractIntentResponse(intent=intent, items=items)

    if _stub_enabled():
        return _stub_intent(body.message)

    prompt = (
        "You are an order-taking assistant for a Pakistani retail shop. Classify the "
        "customer message and extract any products mentioned. The message may be English, "
        "Urdu (Urdu script), or Roman Urdu.\n"
        'Return JSON only: {"intent": one of [ORDER, AVAILABILITY, QUESTION, GREETING, '
        'COMPLAINT, OTHER], "items": [{"product_mention": string, "quantity": number, '
        '"unit": string, "attribute_terms": [string]}]}.\n'
        "Intents: ORDER = the customer wants to BUY / place an order (e.g. 'I want 2 kg "
        "sugar', 'send me rice', 'mujhe cheeni chahiye'). AVAILABILITY = the customer is "
        "only ASKING whether a product is available / in stock / its price, WITHOUT placing "
        "an order (e.g. 'do you have biscuits?', 'is rice available?', 'kya cheeni hai?', "
        "'biscuit ka price kya hai?'). QUESTION = a non-product question. GREETING / "
        "COMPLAINT / OTHER as usual.\n"
        "Rules: put products in `items` for BOTH ORDER and AVAILABILITY (empty otherwise). "
        "`product_mention` is the product as the customer referred to it (keep their words/"
        "language). If quantity isn't stated, use 1. `unit` is the measurement unit the "
        "customer stated for that item (kg, g, gram, liter, litre, ml, piece, dozen, packet, "
        "…) normalized to a short token, or \"\" if they gave a bare count / no unit. "
        "E.g. '2 kg cheeni' -> product_mention 'cheeni', quantity 2, unit 'kg'; '3 rice' -> "
        "quantity 3, unit ''; '500g chai' -> quantity 500, unit 'g'.\n"
        "`attribute_terms` lists any descriptive VARIANT words the customer used that pick a "
        "specific version of a product — colour (blue, red, kaala), size (small/medium/large, "
        "S/M/L, chota/bara), material, karat, etc. Keep the core product in `product_mention` "
        "AND still list those words here. E.g. 'a blue medium t-shirt' -> product_mention "
        "'t-shirt', attribute_terms ['blue', 'medium']; '22k gold ring' -> product_mention "
        "'gold ring', attribute_terms ['22k']. Use [] when no such words are present.\n\n"
        f"Message: {body.message}"
    )
    data = _gemini_json(prompt)
    intent = str(data.get("intent", "OTHER")).upper()
    if intent not in VALID_INTENTS:
        intent = "OTHER"
    items = _parse_items(data) if intent in ("ORDER", "AVAILABILITY") else []
    return ExtractIntentResponse(intent=intent, items=items)


class ExtractImageRequest(BaseModel):
    # Base64-encoded image bytes the customer sent, plus its mime type and any
    # caption they typed with it.
    image_base64: str = Field(..., min_length=1)
    mime_type: str = "image/jpeg"
    caption: str = ""


def _gemini_json_image(prompt: str, image_b64: str, mime: str) -> dict:
    """Call Gemini vision (text prompt + image) in JSON mode and parse the result."""
    from google.genai import types

    client = get_gemini_client()
    # Flash models are multimodal (image in, text out). Override with VISION_MODEL
    # if a different vision-capable model is preferred.
    model = os.getenv("VISION_MODEL", os.getenv("GEMINI_MODEL", DEFAULT_MODEL))
    try:
        img_bytes = base64.b64decode(image_b64)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=422, detail=f"Invalid image_base64: {exc}") from exc
    contents = [prompt, types.Part.from_bytes(data=img_bytes, mime_type=mime)]
    try:
        response = _generate_with_retry(
            client,
            model=model,
            contents=contents,
            config=types.GenerateContentConfig(response_mime_type="application/json"),
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Gemini vision request failed: {exc}") from exc

    raw = (response.text or "").strip()
    try:
        parsed = _json.loads(raw)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Gemini returned non-JSON: {raw[:200]}") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=502, detail="Gemini JSON was not an object.")
    return parsed


@app.post("/extract-order-from-image", response_model=ExtractIntentResponse)
def extract_order_from_image(body: ExtractImageRequest):
    """
    Vision NER for image orders (Module 5). Look at the customer's photo and
    identify the retail PRODUCT(S) they want plus quantities if visible, returning
    the SAME {intent, items} shape as /extract-order-intent so Node runs the
    identical match-product -> stock -> draft-order pipeline. The image may be a
    single product, several products, a shopping list, or a shared promo/ad
    picture. AI_STUB_MODE can't see images, so it falls back to the caption.
    """
    if _stub_enabled():
        if body.caption.strip():
            return _stub_intent(body.caption)
        return ExtractIntentResponse(intent="OTHER", items=[])

    caption_line = (
        f'The customer also typed this caption with the image: "{body.caption}"\n'
        if body.caption.strip()
        else ""
    )
    prompt = (
        "You are an order-taking assistant for a Pakistani retail shop. The customer "
        "sent an IMAGE. Look at it and identify the grocery/retail PRODUCT(S) they want "
        "to order, and the quantity of each if it is visible or written. The image may be "
        "a photo of one product, several products, a handwritten or typed shopping list, "
        "or a promotional/advertisement picture of an item.\n"
        + caption_line
        + 'Return JSON only: {"intent": one of [ORDER, AVAILABILITY, OTHER], '
        '"items": [{"product_mention": string, "quantity": number, "unit": string, '
        '"attribute_terms": [string]}]}.\n'
        "intent = ORDER when the customer clearly wants to BUY the item(s) shown (a shared "
        "product photo/ad or a shopping list counts as an ORDER). AVAILABILITY if the caption "
        "only ASKS whether it is available / its price. OTHER if no product can be identified.\n"
        "product_mention = the product as a shopper would name it (English or Roman Urdu; read "
        "any visible label/text on the image). If a quantity is not shown, use 1. `unit` is the "
        "measurement unit shown/written for that item (kg, g, liter, ml, piece, dozen, …) as a "
        "short token, or \"\" if none is visible. `attribute_terms` lists any variant words "
        "visible/stated that pick a version of the product (colour, size S/M/L, material, "
        "karat), e.g. ['blue', 'medium']; keep the core product in product_mention and use [] "
        "when none apply.\n"
    )
    data = _gemini_json_image(prompt, body.image_base64, body.mime_type)
    intent = str(data.get("intent", "OTHER")).upper()
    if intent not in ("ORDER", "AVAILABILITY", "OTHER"):
        intent = "OTHER"
    items = _parse_items(data) if intent in ("ORDER", "AVAILABILITY") else []
    # No identifiable product -> OTHER (caller asks the customer to type the order).
    if intent in ("ORDER", "AVAILABILITY") and not items:
        intent = "OTHER"
    return ExtractIntentResponse(intent=intent, items=items)


class MatchProductRequest(BaseModel):
    retailer_id: str = Field(..., min_length=1)
    query: str = Field(..., min_length=1)
    top_n: int = 5


@app.post("/match-product")
def match_product(body: MatchProductRequest):
    """Tier-2 semantic match against the retailer's FAISS index (Node owns tier-1)."""
    try:
        return semantic.match(body.retailer_id, body.query, body.top_n)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Semantic match failed: {exc}") from exc


class TranslateMentionRequest(BaseModel):
    mention: str = Field(..., min_length=1)


class TranslateMentionResponse(BaseModel):
    english: str
    model: str


# P-7 (NF-10 / FR-42). The multilingual MiniLM embedder scores correct Urdu-script
# and Roman-Urdu paraphrases too low, so on a tier-1 miss Node also searches with
# an English rendering of the mention and keeps the higher score.
TRANSLATE_MENTION_PROMPT = (
    "A customer of a small Pakistani shop wrote this product mention, which may be "
    "in English, Urdu script or Roman Urdu, and may be misspelled or describe the "
    "product instead of naming it.\n"
    "Translate it into a short English product name (1 to 5 words) that a shop "
    "catalogue would use.\n"
    "Rules:\n"
    "- Translate only what the customer wrote. Do not add a brand, size or quantity "
    "that is not in the mention.\n"
    "- Leave out quantities, units and filler words.\n"
    "- Keep brand names as they are.\n"
    "- If it is already an English product name, return it unchanged.\n"
    'Return JSON only: {{"english": "<short English product name>"}}\n'
    "Mention: {mention}"
)


@app.post("/translate-mention", response_model=TranslateMentionResponse)
def translate_mention(body: TranslateMentionRequest):
    """Translate a product mention to a short English product name (P-7).
    AI_STUB_MODE returns the mention unchanged (Node then skips the second search)."""
    mention = body.mention.strip()
    if _stub_enabled():
        return TranslateMentionResponse(english=mention, model="stub")
    data = _gemini_json(TRANSLATE_MENTION_PROMPT.format(mention=mention))
    english = str(data.get("english") or "").strip()
    return TranslateMentionResponse(
        english=english, model=os.getenv("GEMINI_MODEL", DEFAULT_MODEL)
    )


class ChoiceCandidate(BaseModel):
    product_name: str = Field(..., min_length=1)
    category: str = ""
    description: str = ""


class ChooseProductRequest(BaseModel):
    mention: str = Field(..., min_length=1)
    candidates: list[ChoiceCandidate] = Field(..., min_length=1, max_length=20)


class ChooseProductResponse(BaseModel):
    choice: int  # 1-based position in `candidates`; 0 = none of them
    confidence: str  # "high" | "low"
    model: str


# P-8 (NF-10 / FR-42). The embedder finds products in the right area but confuses
# neighbours (wheat flour / gram flour, butter / ghee). Gemini picks among them.
CHOOSE_PRODUCT_PROMPT = (
    "You help at a small Pakistani shop. A customer asked for a product in words the "
    "shop's search did not recognise. The words may be English, Urdu script or Roman "
    "Urdu, may be misspelled, and may describe the product or its use instead of "
    "naming it.\n"
    "Below are the closest products from the shop's catalogue. Decide which ONE the "
    "customer means, using everyday knowledge of how products are named and used in "
    "Pakistan.\n"
    "Rules:\n"
    "- Being similar or in the same category is not enough: the product must be what "
    "the customer asked for.\n"
    "- If the shop does not have it in this list, answer 0.\n"
    '- confidence is "high" only if a shopkeeper would hand this product over without '
    "asking; if another product in the list fits almost as well, or you are unsure, "
    'pick the likeliest and use "low".\n'
    'Return JSON only: {"choice": <number, or 0>, "confidence": "high" or "low"}\n'
)


@app.post("/choose-product", response_model=ChooseProductResponse)
def choose_product(body: ChooseProductRequest):
    """Pick the product a mention means from the closest semantic matches (P-8).
    Not available in AI_STUB_MODE: Node then keeps the score thresholds."""
    if _stub_enabled():
        raise HTTPException(status_code=503, detail="choose-product needs Gemini.")
    lines = "\n".join(
        f"{i}. {c.product_name} | {c.category} | {c.description[:160]}"
        for i, c in enumerate(body.candidates, 1)
    )
    data = _gemini_json(
        CHOOSE_PRODUCT_PROMPT
        + f"Customer's words: {_json.dumps(body.mention.strip(), ensure_ascii=False)}\n"
        + f"Products:\n{lines}"
    )
    try:
        choice = int(data.get("choice"))
    except (TypeError, ValueError):
        choice = -1
    if not 0 <= choice <= len(body.candidates):
        raise HTTPException(status_code=502, detail="Gemini chose no listed product.")
    confidence = "high" if str(data.get("confidence")).lower() == "high" else "low"
    return ChooseProductResponse(
        choice=choice,
        confidence=confidence,
        model=os.getenv("GEMINI_MODEL", DEFAULT_MODEL),
    )


class RebuildProduct(BaseModel):
    product_id: str
    text: str


class RebuildIndexRequest(BaseModel):
    retailer_id: str = Field(..., min_length=1)
    products: list[RebuildProduct]


@app.post("/rebuild-index")
def rebuild_index(body: RebuildIndexRequest):
    """(Re)build the retailer's FAISS index from the catalog corpus Node supplies."""
    try:
        return semantic.rebuild_index(
            body.retailer_id, [p.model_dump() for p in body.products]
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Index rebuild failed: {exc}") from exc


# ---------------------------------------------------------------------------
# Module 3 (FE-6) — AI-generated vendor recommendation justification.
# Node picks the vendor deterministically (composite_score + offer + stock
# urgency); here we only phrase WHY. Real Gemini text or an AI_STUB_MODE template.
# ---------------------------------------------------------------------------


class RecommendVendorRequest(BaseModel):
    product_name: str = Field(..., min_length=1)
    category: str = ""
    current_stock: int = 0
    low_stock_threshold: int = 0
    # The winning vendor + its offer for THIS product (Node computed the pick).
    vendor: dict = {}
    # How many active vendors that stock the product were compared.
    candidate_count: int = 1
    additional_instructions: str = ""


class RecommendVendorResponse(BaseModel):
    justification: str
    model: str


@app.post("/recommend-vendor", response_model=RecommendVendorResponse)
def recommend_vendor(body: RecommendVendorRequest):
    """
    Turn the chosen vendor + facts into a natural-language sourcing justification
    (FE-6). Real Gemini text when a key is configured; a faithful deterministic
    template under AI_STUB_MODE. The vendor choice + all figures are supplied by
    Node — we never invent them.
    """
    if _stub_enabled():
        text = vendors.stub_vendor_justification(
            body.product_name, body.current_stock, body.low_stock_threshold,
            body.vendor, body.candidate_count,
        )
        return RecommendVendorResponse(justification=text, model="stub")

    prompt = vendors.vendor_prompt(
        body.product_name, body.category, body.current_stock,
        body.low_stock_threshold, body.vendor, body.candidate_count,
        body.additional_instructions,
    )
    data = _gemini_json(prompt)
    text = str(data.get("justification", "")).strip()
    if not text:
        raise HTTPException(status_code=502, detail="Gemini returned no justification.")
    return RecommendVendorResponse(
        justification=text, model=os.getenv("GEMINI_MODEL", DEFAULT_MODEL)
    )

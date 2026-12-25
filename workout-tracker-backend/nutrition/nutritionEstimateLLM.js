"use strict";

const openai = require("../services/openaiClient");

const MACRO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    totals_P_g: { type: "number", minimum: 0, maximum: 400 },
    totals_C_g: { type: "number", minimum: 0, maximum: 800 },
    totals_F_g: { type: "number", minimum: 0, maximum: 300 },
    confidence_0_1: { type: "number", minimum: 0, maximum: 1 },
    // KEY FIX: keep it short so we never hit token limit mid-JSON
    notes: { type: "string", maxLength: 240 }
  },
  required: ["totals_P_g", "totals_C_g", "totals_F_g", "confidence_0_1", "notes"]
};

function clampNumber(x, min, max) {
  const n = Number(x);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function getOutputText(resp) {
  if (!resp) return "";

  if (typeof resp.output_text === "string" && resp.output_text.trim()) {
    return resp.output_text.trim();
  }
  if (typeof resp.outputText === "string" && resp.outputText.trim()) {
    return resp.outputText.trim();
  }

  const out = resp.output;
  if (!Array.isArray(out)) return "";

  const parts = [];
  for (const item of out) {
    const content = item && item.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (c && typeof c.text === "string") parts.push(c.text);
      if (c && typeof c.output_text === "string") parts.push(c.output_text);
    }
  }
  return parts.join("").trim();
}

function safeJsonParse(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;

  // direct
  try {
    return JSON.parse(s);
  } catch (_) {}

  // fallback: extract first {...}
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;

  const candidate = s.slice(start, end + 1);
  try {
    return JSON.parse(candidate);
  } catch (_) {
    return null;
  }
}

async function estimateNutritionTotalsLLM({
  breakfast_desc = "",
  lunch_desc = "",
  dinner_desc = "",
  snacks_desc = ""
} = {}) {
  const payload = { breakfast_desc, lunch_desc, dinner_desc, snacks_desc };

  const nothingThere =
    !String(breakfast_desc || "").trim() &&
    !String(lunch_desc || "").trim() &&
    !String(dinner_desc || "").trim() &&
    !String(snacks_desc || "").trim();

  if (nothingThere) {
    return {
      totals_P_g: 0,
      totals_C_g: 0,
      totals_F_g: 0,
      totals_kcal: 0,
      estimate_confidence_0_1: 0,
      estimate_notes: "No meal descriptions provided.",
      estimate_source: "llm",
      estimate_at: new Date().toISOString()
    };
  }

  const system = [
    "You estimate daily nutrition macros from freeform meal descriptions.",
    "Return totals for the entire day (protein/carbs/fat grams).",
    "Be conservative when quantities are missing.",
    "IMPORTANT: notes MUST be a single short line (<= 240 chars). No lists. No line breaks.",
    "Return ONLY valid JSON that matches the provided JSON schema exactly."
  ].join(" ");

  const user = [
    "Estimate totals for protein/carbs/fat in grams for this day.",
    "Meal descriptions JSON:",
    JSON.stringify(payload)
  ].join("\n");

  const resp = await openai.responses.create({
    model: process.env.OPENAI_NUTRITION_MODEL || "gpt-5.2",
    input: [
      { role: "system", content: system },
      { role: "user", content: user }
    ],
    // KEY FIX: give enough room so JSON can't be cut off
    max_output_tokens: 500,
    temperature: 0,
    text: {
      format: {
        type: "json_schema",
        name: "nutrition_totals",
        strict: true,
        schema: MACRO_SCHEMA
      }
    }
  });

  const raw = getOutputText(resp);

  const parsed = safeJsonParse(raw);
  if (!parsed) {
    const preview = String(raw || "").slice(0, 1200);
    console.error("LLM nutrition raw (preview):", preview);
    console.error("LLM nutrition raw length:", String(raw || "").length);
    throw new Error("Failed to parse JSON from LLM output_text.");
  }

  const totals_P_g = clampNumber(parsed.totals_P_g, 0, 400);
  const totals_C_g = clampNumber(parsed.totals_C_g, 0, 800);
  const totals_F_g = clampNumber(parsed.totals_F_g, 0, 300);
  const totals_kcal = Math.round(totals_P_g * 4 + totals_C_g * 4 + totals_F_g * 9);

  return {
    totals_P_g,
    totals_C_g,
    totals_F_g,
    totals_kcal,
    estimate_confidence_0_1: clampNumber(parsed.confidence_0_1, 0, 1),
    estimate_notes: String(parsed.notes || "").slice(0, 240),
    estimate_source: "llm",
    estimate_at: new Date().toISOString()
  };
}

module.exports = {
  estimateNutritionTotalsLLM
};

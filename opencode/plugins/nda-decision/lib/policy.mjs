import { maxLevel, riskFloor } from "./risk.mjs";

const DEFAULT_MIN_CONFIDENCE = 0.8;

function minConfidence(env) {
  const value = Number(
    (env || process.env).NDA_DECISION_MIN_CONFIDENCE || DEFAULT_MIN_CONFIDENCE,
  );
  return Number.isFinite(value) ? value : DEFAULT_MIN_CONFIDENCE;
}

export function decide({
  task,
  classification,
  previousLevel,
  env,
} = {}) {
  const floor = riskFloor(task);
  const result = classification || { ok: false, reason: "unavailable" };
  let level = "L2";
  let source = "fallback";
  let confidenceState = "unavailable";
  let clarify = floor.investigate;
  let investigate = floor.investigate;

  if (result.ok) {
    if (typeof result.confidence === "number" && result.confidence < minConfidence(env)) {
      confidenceState = "low";
      level = "L2";
      source = "fallback";
    } else if (typeof result.confidence === "number") {
      confidenceState = "scored";
      level = result.level;
      source = "jev";
    } else {
      confidenceState = "unavailable";
      level = "L2";
      source = "fallback";
    }
    if (result.clarify === "yes") clarify = true;
  }

  const floored = maxLevel(level, floor.level);
  if (floored !== level && floor.level === floored) source = "risk-floor";
  level = floored;

  let promoted = false;
  if (previousLevel) {
    const held = maxLevel(level, previousLevel);
    if (held !== previousLevel && maxLevel(previousLevel, level) === level) {
      promoted = previousLevel !== level;
    }
    if (held !== level) {
      level = held;
      source = "held-floor";
    } else if (previousLevel !== level && maxLevel(previousLevel, level) === level) {
      promoted = true;
    }
  }

  if (floor.level === "L3" && level === "L3" && source !== "held-floor") {
    source = source === "jev" && result.level === "L3" ? "jev" : "risk-floor";
  }

  return {
    level,
    source,
    clarify,
    investigate,
    confidenceState,
    confidence: result.ok ? result.confidence : undefined,
    floor: floor.level,
    promoted,
    reasons: floor.reasons,
  };
}

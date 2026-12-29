import { isSensitive, sanitizeRequest } from "./sanitize.mjs";

const DEFAULT_MODEL = "openrouter/typesafe/jev-1.16";
const DEFAULT_TIMEOUT_MS = 20000;
const LEVELS = new Set(["L1", "L2", "L3"]);
const CLARIFY = new Set(["yes", "no"]);

export const QUESTIONS = Object.freeze({
  level: {
    type: "choice",
    instructions: "Choose the minimum safe engineering workflow.",
    criteria: {
      L1: "Localized, clear and directly testable, no sensitive changes",
      L2: "Standard feature or coordinated changes in related components",
      L3: "High risk, breaking contract, risky migration or cross-service change",
    },
  },
  clarify: {
    type: "choice",
    instructions:
      "Is a material decision missing that cannot be resolved by inspection?",
    criteria: {
      yes: "Missing required intent or authority",
      no: "Safe to proceed",
    },
  },
});

export function normalizeSystemOneUrl(base) {
  const raw = String(base || "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  if (raw.endsWith("/v1/systemone")) return raw;
  if (raw.endsWith("/systemone")) return raw;
  if (raw.endsWith("/v1")) return `${raw}/systemone`;
  return `${raw}/v1/systemone`;
}

function envOf(env) {
  return env || process.env;
}

function timeoutMs(env) {
  const value = Number(envOf(env).NDA_DECISION_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

function isLoopback(url) {
  return ["127.0.0.1", "localhost", "::1"].includes(url.hostname);
}

function allowLoopback(env) {
  return String(envOf(env).NDA_DECISION_ALLOW_LOOPBACK || "") === "1";
}

function finiteConfidence(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function fail(reason, extra = {}) {
  return { ok: false, reason, ...extra };
}

export async function classifyWithJev({
  request,
  env,
  fetchImpl,
  log,
} = {}) {
  const settings = envOf(env);
  const emit = typeof log === "function" ? log : () => {};
  const sanitized = sanitizeRequest(request);
  if (isSensitive(request) && isSensitive(sanitized)) {
    emit({ event: "classify-skip", reason: "sensitive-input" });
    return fail("sensitive-input");
  }
  if (
    isSensitive(request) &&
    /\b(api key|secret|credential|private key|password)\b|khóa api|bí mật/i.test(
      String(request || ""),
    )
  ) {
    emit({ event: "classify-skip", reason: "sensitive-input" });
    return fail("sensitive-input");
  }
  const key = String(settings.OMNIROUTE_API_KEY || "").trim();
  if (!key) {
    emit({ event: "classify-skip", reason: "missing-credential" });
    return fail("missing-credential");
  }
  const endpoint = normalizeSystemOneUrl(settings.OMNIROUTE_BASE_URL);
  if (!endpoint) {
    emit({ event: "classify-skip", reason: "missing-endpoint" });
    return fail("missing-endpoint");
  }
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    return fail("invalid-endpoint");
  }
  if (parsed.protocol !== "https:") {
    if (!(parsed.protocol === "http:" && isLoopback(parsed) && allowLoopback(settings))) {
      emit({ event: "classify-skip", reason: "insecure-endpoint" });
      return fail("insecure-endpoint");
    }
  }

  const payload = {
    model: String(settings.NDA_DECISION_MODEL || DEFAULT_MODEL),
    state: { request: sanitized },
    questions: QUESTIONS,
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs(settings));
  const started = Date.now();
  try {
    const response = await (fetchImpl || fetch)(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: controller.signal,
    });
    const durationMs = Date.now() - started;
    if (response.status >= 300 && response.status < 400) {
      emit({ event: "classify-fail", reason: "redirect", status: response.status, durationMs });
      return fail("redirect", { status: response.status, durationMs });
    }
    if (!response.ok) {
      emit({
        event: "classify-fail",
        reason: `http-${response.status}`,
        status: response.status,
        durationMs,
      });
      return fail(`http-${response.status}`, { status: response.status, durationMs });
    }
    let body;
    try {
      body = await response.json();
    } catch {
      emit({ event: "classify-fail", reason: "invalid-answer", durationMs });
      return fail("invalid-answer", { durationMs });
    }
    const level = body?.answers?.level?.choice;
    const clarify = body?.answers?.clarify?.choice;
    const confidence = body?.answers?.level?.confidence;
    if (!LEVELS.has(level) || !CLARIFY.has(clarify) || !finiteConfidence(confidence) || !finiteConfidence(body?.answers?.clarify?.confidence)) {
      emit({ event: "classify-fail", reason: "invalid-answer", durationMs });
      return fail("invalid-answer", { durationMs });
    }
    emit({
      event: "classify-ok",
      level,
      clarify,
      confidence,
      durationMs,
    });
    return {
      ok: true,
      level,
      clarify,
      confidence,
      durationMs,
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    const reason = error?.name === "AbortError" ? "timeout" : "unavailable";
    emit({ event: "classify-fail", reason, durationMs });
    return fail(reason, { durationMs });
  } finally {
    clearTimeout(timer);
  }
}

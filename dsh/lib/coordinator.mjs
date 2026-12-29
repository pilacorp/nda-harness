import { aliasForLevel, isUserMessage, normalizeEvent } from "./routing.mjs";

const MAX_AGENTS = 64;

function sameRoute(left, right) {
  return Boolean(left && right && left.provider === right.provider && left.model === right.model);
}

function sameSelection(left, right) {
  return sameRoute(left, right) && (left?.reasoningEffort ?? undefined) === (right?.reasoningEffort ?? undefined);
}

function cloneSelection(selection) {
  if (!selection?.provider || !selection?.model) return undefined;
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
  };
}

function bounded(map, limit) {
  while (map.size > limit) map.delete(map.keys().next().value);
}

function effortSupported(info, effort) {
  if (!effort) return true;
  const efforts = info?.reasoning?.efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) return false;
  return efforts.some((item) => item?.id === effort);
}

function modalitiesSupported(info, needed) {
  const declared = info?.inputModalities;
  if (!declared) return ![...needed].some((item) => item !== "text");
  return [...needed].every((item) => item === "text" || declared.includes(item));
}

function positiveContext(info) {
  return Number.isInteger(info?.context?.contextWindow) && info.context.contextWindow > 0;
}

export function createCoordinator({
  router,
  routes,
  llm,
  log,
  roleFor,
  strict = false,
} = {}) {
  const agents = new Map();
  const metadata = new Map();
  let advertisedIds;
  const emit = typeof log === "function" ? log : () => {};
  let disposed = false;

  const stateFor = (agent) => {
    let state = agents.get(agent);
    if (!state) {
      state = {
        sessionId: String(agent?.session?.id ?? ""),
        baseline: undefined,
        owned: undefined,
        pending: new Map(),
        batch: undefined,
        prefetch: undefined,
      };
      agents.set(agent, state);
      bounded(agents, MAX_AGENTS);
    }
    return state;
  };

  async function resolveInfo(provider, model) {
    const key = `${provider}/${model}`;
    const cached = metadata.get(key);
    if (cached) return cached;
    if (!llm?.resolveModelInfo) return undefined;
    try {
      const info = await llm.resolveModelInfo(provider, model);
      if (info) metadata.set(key, info);
      return info;
    } catch {
      return undefined;
    }
  }

  async function prefetchMetadata() {
    const models = new Set([routes.source, ...Object.values(routes.aliases)]);
    await Promise.all([...models].map((model) => resolveInfo(routes.provider, model)));
    if (!llm?.listModels) return;
    try {
      const listed = await llm.listModels(routes.provider);
      advertisedIds = Array.isArray(listed) && listed.length ? new Set(listed.map((item) => item?.id).filter(Boolean)) : undefined;
    } catch {
      advertisedIds = undefined;
    }
  }

  function currentOf(agent) {
    try { return cloneSelection(agent?.model?.current?.()); } catch { return undefined; }
  }

  function owns(agent, state) {
    const current = currentOf(agent);
    if (!sameRoute(current, state.owned)) return false;
    // The adapter may materialize its default effort in the request header.
    const defaultEffort = metadata.get(`${current.provider}/${current.model}`)?.reasoning?.defaultEffort;
    return sameSelection(current, state.owned)
      || (!state.owned.reasoningEffort && current.reasoningEffort === defaultEffort);
  }

  function userOverride(agent, state) {
    const current = currentOf(agent);
    if (!current) return false;
    if (state.owned) return !owns(agent, state);
    if (state.baseline) return !sameSelection(current, state.baseline) && current.model !== routes.source;
    return current.provider !== routes.provider || current.model !== routes.source;
  }

  function eligibleAgent(agent) {
    return roleFor(agent) === "nda-orchestrator";
  }

  function sourceEligible(agent, state) {
    const current = currentOf(agent);
    if (!current) return false;
    if (state.owned && sameRoute(current, state.owned)) return true;
    return current.provider === routes.provider && current.model === routes.source;
  }

  function restore(agent, state, reason) {
    if (!state.baseline || !owns(agent, state)) {
      state.owned = undefined;
      return;
    }
    try {
      agent.model.select(state.baseline);
      emit({ event: "route-restore", alias: state.baseline.model, reason });
    } catch (error) {
      emit({ event: "route-restore", reason: "restore-failed" });
    }
    state.owned = undefined;
  }

  function selectOwned(agent, state, selection, decision) {
    const current = currentOf(agent);
    if (sameSelection(current, selection)) {
      state.owned = cloneSelection(selection);
      return;
    }
    try {
      agent.model.select(selection);
      state.owned = cloneSelection(selection);
      emit({
        event: "route-select",
        level: decision?.level,
        alias: selection.model,
        reason: decision?.fallbackReason || decision?.source,
      });
    } catch {
      emit({ event: "route-select", level: decision?.level, alias: selection.model, reason: "select-failed" });
    }
  }

  function targetSelection(state, decision, message) {
    const alias = aliasForLevel(decision?.level, routes);
    if (!alias) return undefined;
    const target = metadata.get(`${routes.provider}/${alias}`);
    const baseline = metadata.get(`${state.baseline?.provider}/${state.baseline?.model}`)
      || metadata.get(`${routes.provider}/${routes.source}`);
    if (!target || !baseline) return { skip: "missing-context" };
    if (advertisedIds && (!advertisedIds.has(alias) || !advertisedIds.has(routes.source))) return { skip: "missing-alias" };
    if (!positiveContext(target) || !positiveContext(baseline)) return { skip: "missing-context" };
    if (!modalitiesSupported(target, message?.modalities || ["text"])) return { skip: "unsupported-modality" };
    const effort = state.baseline?.reasoningEffort;
    const selection = { provider: routes.provider, model: alias };
    if (effort && effortSupported(target, effort)) selection.reasoningEffort = effort;
    return { selection };
  }

  function applyDecision(agent, state, decision, event) {
    if (!decision || !eligibleAgent(agent)) return;
    if (userOverride(agent, state) || !sourceEligible(agent, state)) {
      if (userOverride(agent, state)) state.owned = undefined;
      return;
    }
    if (!state.baseline) state.baseline = currentOf(agent) || { provider: routes.provider, model: routes.source };
    const resolved = targetSelection(state, decision, event);
    if (!resolved || resolved.skip) {
      emit({ event: "route-skip", level: decision.level, reason: resolved?.skip || "unavailable-target" });
      if (state.owned && !sameRoute(state.owned, state.baseline) && decision.level !== "L1") {
        restore(agent, state, "unsafe-previous-alias");
      }
      return;
    }
    selectOwned(agent, state, resolved.selection, decision);
  }

  function inserted({ agent, message }) {
    if (disposed || !agent || !message) return;
    const state = stateFor(agent);
    if (!eligibleAgent(agent) || !isUserMessage(message)) return;
    const event = normalizeEvent(agent, message, { role: roleFor(agent), strict });
    const speculated = router.speculate(event);
    if (!speculated.classify) return;
    state.pending.set(event.messageId, event);
    const work = async () => {
      await router.whenSpeculative(event);
      await prefetchMetadata();
      const current = currentOf(agent);
      if (current) await resolveInfo(current.provider, current.model);
    };
    if (agent.status === "idle" && typeof agent.runMaintenance === "function") {
      try {
        const reserved = agent.runMaintenance(async (signal) => {
          if (signal?.aborted) return;
          await work();
        });
        reserved.catch(() => {});
      } catch {
        void work();
      }
      return;
    }
    if (!state.prefetch) {
      state.prefetch = event.messageId;
      void work().finally(() => {
        if (state.prefetch === event.messageId) state.prefetch = undefined;
      });
    }
  }

  function claimed({ agent, message }) {
    if (disposed || !agent || !message) return;
    const state = stateFor(agent);
    state.batch = state.batch || { turnMessages: 0, decision: undefined };
    if (!isUserMessage(message) || !eligibleAgent(agent)) return;
    const event = state.pending.get(String(message.id)) || normalizeEvent(agent, message, { role: roleFor(agent), strict });
    const committed = router.commitClaim(event, { fold: state.batch.decision });
    state.pending.delete(String(message.id));
    if (committed.pause) restore(agent, state, committed.reason);
    if (!committed.classify || !committed.decision) return;
    state.batch.decision = committed.decision;
    applyDecision(agent, state, committed.decision, event);
  }

  function discarded({ agent, message }) {
    if (!agent || !message) return;
    const state = agents.get(agent);
    const event = state?.pending.get(String(message.id)) || {
      sessionId: String(agent.session?.id ?? ""),
      messageId: String(message.id ?? ""),
    };
    router.discard(event);
    state?.pending.delete(String(message.id));
  }

  function idle({ agent, status }) {
    if (status !== "idle" || !agent) return;
    const state = agents.get(agent);
    if (!state) return;
    state.batch = undefined;
    restore(agent, state, "idle");
    state.baseline = undefined;
  }

  function forget(agent) {
    const state = agents.get(agent);
    if (state) {
      restore(agent, state, "dispose");
      router.forget(state.sessionId);
      agents.delete(agent);
    } else if (agent?.session?.id) {
      router.forget(String(agent.session.id));
    }
  }

  function resetBatch(agent) {
    const state = agents.get(agent);
    if (state) state.batch = undefined;
  }

  return {
    inserted,
    claimed,
    discarded,
    idle,
    forget,
    resetBatch,
    prefetchMetadata,
    dispose() {
      disposed = true;
      for (const [agent, state] of agents) restore(agent, state, "unload");
      agents.clear();
      metadata.clear();
      advertisedIds = undefined;
    },
  };
}

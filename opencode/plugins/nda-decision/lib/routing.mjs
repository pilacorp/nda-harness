const LEVEL_ALIAS = Object.freeze({
  L1: "ask",
  L2: "implement",
  L3: "plan",
});

export const ROUTE_PROVIDER = "omniroute";
export const ROUTE_SOURCE_MODEL = "implement";
export const ROUTE_ALIASES = Object.freeze(["ask", "implement", "plan"]);

export function aliasForLevel(level) {
  return typeof level === "string" && Object.hasOwn(LEVEL_ALIAS, level) ? LEVEL_ALIAS[level] : undefined;
}

export function decisionEnabled(ctx, env = process.env) {
  if (ctx?.options?.enabled === false) return false;
  if (String((env || process.env).NDA_DECISION_ENABLED || "1") === "0") return false;
  return true;
}

export function modelRoutingEnabled(ctx, env = process.env) {
  if (!decisionEnabled(ctx, env)) return false;
  const flag = String((env || process.env).NDA_MODEL_ROUTING ?? "");
  if (flag === "0") return false;
  if (flag === "1") return true;
  return ctx?.options?.modelRouting === true;
}

export function isRoutableSelection(model) {
  return Boolean(
    model &&
      model.providerID === ROUTE_PROVIDER &&
      model.id === ROUTE_SOURCE_MODEL,
  );
}

export function routedModel(alias) {
  return { providerID: ROUTE_PROVIDER, id: alias };
}

function catalogIds(listed) {
  if (!listed) return [];
  const items = Array.isArray(listed)
    ? listed
    : typeof listed[Symbol.iterator] === "function"
      ? [...listed]
      : [];
  return items
    .map((item) => item?.id || item?.modelID || item?.modelId)
    .filter((id) => typeof id === "string" && id);
}

export async function listLocalAliases(ctx) {
  if (typeof ctx?.model?.transform === "function") {
    try {
      let ids = [];
      const registration = await ctx.model.transform((editor) => {
        ids = catalogIds(editor?.list?.(ROUTE_PROVIDER));
        if (!ids.length && typeof editor?.get === "function") {
          ids = ROUTE_ALIASES.filter((id) => editor.get(ROUTE_PROVIDER, id));
        }
      });
      if (registration && typeof registration.dispose === "function") {
        await registration.dispose();
      }
      if (ids.length) return new Set(ids);
    } catch {
      // Catalog lookup is optional; a missing alias can still fail at the provider.
    }
  }
  try {
    if (typeof ctx?.model?.list === "function") {
      const listed = await ctx.model.list();
      const items = Array.isArray(listed?.data)
        ? listed.data
        : Array.isArray(listed)
          ? listed
          : [];
      const omniIds = catalogIds(
        items.filter((item) => !item?.providerID || item.providerID === ROUTE_PROVIDER),
      ).filter((id) => ROUTE_ALIASES.includes(id));
      if (omniIds.length) return new Set(omniIds);
    }
  } catch {
    // Ignore host catalog errors and leave availability unknown.
  }
  return undefined;
}

export function aliasIsAvailable(available, alias) {
  if (!available) return true;
  return available.has(alias);
}

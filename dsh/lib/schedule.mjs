import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";

export const MAX_CHILDREN = 3;
export const REVIEW_LIMIT = 2;
const READ_ROLES = new Set(["nda-explorer", "nda-reviewer"]);

function abortError() {
  const error = new Error("nda_delegate aborted");
  error.name = "AbortError";
  return error;
}

/** Resolve a declared path against the host cwd, following existing symlinks. */
export function canonicalPath(input, cwd) {
  if (typeof input !== "string") return undefined;
  const trimmed = input.trim();
  if (!trimmed || trimmed.includes("\0") || typeof cwd !== "string" || !cwd) return undefined;
  if (trimmed.split(sep).includes("..") || /[*?{}[\]]/.test(trimmed)) return undefined;
  let current = resolve(cwd, trimmed);
  const missing = [];
  while (true) {
    try {
      const real = realpathSync(current);
      return missing.length ? resolve(real, ...missing.reverse()) : real;
    } catch (error) {
      if (error.code !== "ENOENT") return undefined;
      // A dangling symlink is not a new file. Its target may be another writer's path.
      try {
        if (lstatSync(current, { throwIfNoEntry: false })) return undefined;
      } catch {
        return undefined;
      }
      const parent = dirname(current);
      if (parent === current) return undefined;
      missing.push(basename(current));
      current = parent;
    }
  }
}

export function scopesOverlap(left = [], right = []) {
  const prefix = (path) => path.endsWith(sep) ? path : path + sep;
  for (const a of left) {
    for (const b of right) {
      if (a === b || a.startsWith(prefix(b)) || b.startsWith(prefix(a))) return true;
    }
  }
  return false;
}

/** Developers without a verified file list run alone. Other writers do the same. */
export function jobFor(role, args = {}, cwd) {
  if (READ_ROLES.has(role)) return { mode: "read", paths: [] };
  if (role !== "nda-developer") return { mode: "exclusive", paths: [] };
  const files = args.files;
  if (!Array.isArray(files) || files.length === 0) return { mode: "exclusive", paths: [] };
  const paths = [];
  for (const file of files) {
    const canonical = canonicalPath(file, cwd);
    if (!canonical) return { mode: "exclusive", paths: [] };
    paths.push(canonical);
  }
  return { mode: "write", paths };
}

function canStart(state, job) {
  if (state.running >= MAX_CHILDREN) return false;
  if (job.mode === "exclusive") return state.running === 0;
  if (state.exclusiveActive) return false;
  if (job.mode === "read") return state.holders.every((held) => held.mode === "read");
  return state.holders.every((held) => held.mode === "write" && !scopesOverlap(held.paths, job.paths));
}

export function createScheduler() {
  const parents = new Map();
  let disposed = false;

  const stateFor = (parentId) => {
    const key = String(parentId || "");
    let state = parents.get(key);
    if (!state) {
      state = {
        running: 0,
        exclusiveActive: false,
        holders: [],
        queue: [],
        reviewTurn: undefined,
        reviews: new Map(),
      };
      parents.set(key, state);
    }
    return state;
  };

  function pump(state) {
    while (state.queue.length) {
      const next = state.queue[0];
      if (next.signal?.aborted) {
        state.queue.shift();
        next.reject(abortError());
        continue;
      }
      if (!canStart(state, next.job)) break;
      state.queue.shift();
      state.running += 1;
      if (next.job.mode === "exclusive") state.exclusiveActive = true;
      state.holders.push(next.job);
      next.resolve(() => release(state, next.job));
    }
  }

  function release(state, job) {
    const index = state.holders.indexOf(job);
    if (index >= 0) state.holders.splice(index, 1);
    if (state.running > 0) state.running -= 1;
    if (job.mode === "exclusive") state.exclusiveActive = false;
    pump(state);
  }

  function acquire(parentId, job, signal) {
    if (disposed) return Promise.reject(new Error("nda_delegate scheduler disposed"));
    if (signal?.aborted) return Promise.reject(abortError());
    const state = stateFor(parentId);
    return new Promise((resolve, reject) => {
      const waiter = { job, resolve, reject, signal };
      const onAbort = () => {
        const index = state.queue.indexOf(waiter);
        if (index >= 0) state.queue.splice(index, 1);
        reject(abortError());
        pump(state);
      };
      waiter.resolve = (releaseFn) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(releaseFn);
      };
      waiter.reject = (error) => {
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      state.queue.push(waiter);
      pump(state);
    });
  }

  function admitReview(parentId, turn, phase, evidence) {
    const state = stateFor(parentId);
    const current = Number.isFinite(turn) ? turn : 0;
    if (state.reviewTurn !== current) {
      state.reviewTurn = current;
      state.reviews = new Map();
    }
    const key = phase === "spec" || phase === "code" ? phase : "unspecified";
    const bucket = state.reviews.get(key) || { count: 0, evidence: new Set() };
    if (evidence && bucket.evidence.has(evidence)) return { ok: false, reason: "repeat" };
    if (bucket.count >= REVIEW_LIMIT) return { ok: false, reason: "budget" };
    bucket.count += 1;
    if (evidence) bucket.evidence.add(evidence);
    state.reviews.set(key, bucket);
    return { ok: true, phase: key, remaining: REVIEW_LIMIT - bucket.count };
  }

  function refundReview(parentId, turn, phase, evidence) {
    const state = parents.get(String(parentId || ""));
    if (!state || state.reviewTurn !== (Number.isFinite(turn) ? turn : 0)) return;
    const key = phase === "spec" || phase === "code" ? phase : "unspecified";
    const bucket = state.reviews.get(key);
    if (!bucket) return;
    if (bucket.count > 0) bucket.count -= 1;
    if (evidence) bucket.evidence.delete(evidence);
  }

  function forget(parentId) {
    const state = parents.get(String(parentId || ""));
    if (!state) return;
    for (const waiter of state.queue.splice(0)) waiter.reject(abortError());
    parents.delete(String(parentId || ""));
  }

  return {
    acquire,
    admitReview,
    refundReview,
    forget,
    dispose() {
      disposed = true;
      for (const id of [...parents.keys()]) forget(id);
    },
  };
}

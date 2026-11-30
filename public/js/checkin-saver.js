// Autosave for the daily check-in.
//
// The screen is the source of truth for what the person wants: each day keeps the set of
// activity ids they have ticked ("desired") and a version that goes up with every tap.
// Saves always send the whole set, one request at a time. When an answer arrives it is
// adopted only if no tap happened since that request was sent; otherwise the newer taps
// stay and are sent again. A failed save keeps the taps and is retried.

const DEBOUNCE_MS = 600;
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

/**
 * `save(date, ids, { keepalive })` sends one day and resolves to the server's answer
 * (`{ saved: { activities, ignored } }`); it rejects with an ApiError.
 * `onIgnored(date, ignored)` reports ids the server refused to count.
 * `onRefused(date, error)` reports a save the server will never accept (day closed, signed out).
 * `onSettled()` fires when everything has been saved.
 */
export function createCheckinSaver({ save, onIgnored, onRefused, onSettled }) {
  const days = new Map();
  const listeners = new Set();
  let debounceTimer = null;
  let retryTimer = null;
  let failures = 0;
  let saving = false;

  function changed() {
    for (const listener of [...listeners]) listener();
  }

  function entryFor(date, serverIds = []) {
    let entry = days.get(date);
    if (!entry) {
      entry = { desired: new Set(serverIds), version: 0, syncedVersion: 0, failed: false };
      days.set(date, entry);
    }
    return entry;
  }

  const isDirty = (entry) => entry.version !== entry.syncedVersion;

  function nextDirty() {
    for (const [date, entry] of days) if (isDirty(entry)) return [date, entry];
    return null;
  }

  function adopt(entry, sentVersion, saved) {
    entry.failed = false;
    if (entry.version === sentVersion) {
      entry.desired = new Set(saved.activities);
      entry.syncedVersion = entry.version;
      return;
    }
    // Newer taps are waiting: keep them, minus anything the server said can never count here.
    for (const { id } of saved.ignored) entry.desired.delete(id);
  }

  function scheduleRetry() {
    const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
    failures += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => flush(), delay);
  }

  /** Returns false when the queue should stop for now. */
  function handleFailure(date, entry, error) {
    if (error.isTransient) {
      entry.failed = true;
      scheduleRetry();
      return false;
    }
    days.delete(date);
    onRefused(date, error);
    return true;
  }

  /** Sends every unsaved day now. Safe to call at any time; one request runs at a time. */
  async function flush({ keepalive = false } = {}) {
    clearTimeout(debounceTimer);
    clearTimeout(retryTimer);
    debounceTimer = null;
    if (saving) return;
    saving = true;
    let reachedServer = false;
    try {
      for (let next = nextDirty(); next; next = nextDirty()) {
        const [date, entry] = next;
        const sentVersion = entry.version;
        changed();
        try {
          const body = await save(date, [...entry.desired].sort((a, b) => a - b), { keepalive });
          failures = 0;
          reachedServer = true;
          adopt(entry, sentVersion, body.saved);
          if (body.saved.ignored.length > 0) onIgnored(date, body.saved.ignored);
        } catch (error) {
          if (!handleFailure(date, entry, error)) break;
        }
      }
    } finally {
      saving = false;
      changed();
    }
    if (reachedServer && !nextDirty()) onSettled();
  }

  function scheduleFlush() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => flush(), DEBOUNCE_MS);
  }

  return {
    /** Calls `listener` whenever a ticked set or a save status changes. Returns the unsubscribe function. */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** The ids ticked for `date`: local taps when there are any, else what the server has. */
    ids(date, serverIds) {
      return entryFor(date, serverIds).desired;
    },

    /** Replaces the ticked set for `date` after a tap and schedules a save. */
    set(date, ids) {
      const entry = entryFor(date);
      entry.desired = new Set(ids);
      entry.version += 1;
      changed();
      scheduleFlush();
    },

    /** 'saving' while anything for `date` is unsent or in flight, 'error' after a failed attempt, else 'saved'. */
    status(date) {
      const entry = days.get(date);
      if (!entry || !isDirty(entry)) return 'saved';
      return entry.failed && !saving ? 'error' : 'saving';
    },

    /** True from a failed save until that day is saved after all; automatic retries in between do not clear it. */
    isFailing() {
      return [...days.values()].some((entry) => entry.failed);
    },

    /** True while any day still has taps the server has not confirmed. */
    hasUnsaved() {
      return nextDirty() !== null;
    },

    /** Takes fresh server data for every day that has no unsaved taps. */
    sync(checkins) {
      for (const [date, entry] of days) {
        if (!isDirty(entry)) entry.desired = new Set(checkins[date]?.activities ?? []);
      }
    },

    /** Forgets everything, for sign-out. */
    reset() {
      clearTimeout(debounceTimer);
      clearTimeout(retryTimer);
      const hadDays = days.size > 0;
      days.clear();
      failures = 0;
      if (hadDays) changed();
    },

    flush,
  };
}

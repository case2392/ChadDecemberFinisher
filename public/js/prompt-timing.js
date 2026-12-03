// When a one-time question (the reminders prompt, the photo prompt) may open by itself.
//
// It waits until the first render has settled: the fonts have loaded and about a second
// more has passed, while the page is in view. It does not open at all in this page load
// once the person has tapped or typed meanwhile (they came to do something; a later
// visit will do). And at most one such question opens by itself per page load, whichever
// it is: the next one waits for a later visit.

const SETTLE_MS = 900;

/** True once a question has opened by itself in this page load. */
let askedInThisLoad = false;

/** True while no question has opened by itself yet in this page load. */
export function mayAskInThisLoad() {
  return !askedInThisLoad;
}

/** One question's wait. `start(ask)` begins it; `ask()` returns true when it showed the question. */
export function createPromptTiming() {
  /** `{ ask, timer, onVisible }` while waiting. */
  let waiting = null;

  function stop() {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    window.removeEventListener('pointerdown', stop, true);
    window.removeEventListener('keydown', stop, true);
    document.removeEventListener('visibilitychange', waiting.onVisible);
    waiting = null;
  }

  function fire() {
    const { ask } = waiting;
    stop();
    if (askedInThisLoad) return;
    if (ask()) askedInThisLoad = true;
  }

  /** Waits for the page to settle, and for it to be in view, before asking. */
  function settle() {
    clearTimeout(waiting.timer);
    if (document.hidden) return;
    waiting.timer = setTimeout(fire, SETTLE_MS);
  }

  return {
    start(ask) {
      stop();
      if (askedInThisLoad) return;
      waiting = { ask, timer: 0, onVisible: () => settle() };
      window.addEventListener('pointerdown', stop, true);
      window.addEventListener('keydown', stop, true);
      document.addEventListener('visibilitychange', waiting.onVisible);
      const started = waiting;
      document.fonts.ready.then(() => {
        if (waiting === started) settle();
      });
    },
    stop,
  };
}

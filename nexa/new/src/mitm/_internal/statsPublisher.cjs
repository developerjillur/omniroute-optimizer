"use strict";

// Keep request bookkeeping in memory. Publish a consistent snapshot after a
// burst, with at most one write in flight, so slower disks cannot reorder it.
function createStatsPublisher(snapshot, publish) {
  let pending = false;
  let timer;
  let writing;

  function schedule() {
    pending = true;
    if (!timer && !writing) {
      timer = setTimeout(flush, 200);
      timer.unref();
    }
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (writing) return writing.then(() => (pending ? flush() : undefined));
    if (!pending) return Promise.resolve();
    pending = false;
    writing = publish(snapshot())
      .catch(() => {})
      .finally(() => {
        writing = undefined;
        if (pending) schedule();
      });
    return writing;
  }

  return { schedule, flush };
}

module.exports = { createStatsPublisher };

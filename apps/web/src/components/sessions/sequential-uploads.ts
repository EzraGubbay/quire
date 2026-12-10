/**
 * A queue that runs `start` for each item one at a time, in order: the next item starts only once the previous one has
 * called its `settled` callback (on success or failure, so one bad file never stops the rest). `settled` is idempotent.
 * Items pushed while the queue is running join its end, so one queue never interleaves two batches.
 * The from-deck route numbers unnumbered files in finish order, so the client has to finish them in sorted order.
 */
export function createSequentialQueue<T>(): (
  items: T[],
  start: (item: T, settled: () => void) => void,
) => void {
  const pending: Array<{ item: T; start: (item: T, settled: () => void) => void }> = [];
  let running = false;
  const next = () => {
    const job = pending.shift();
    if (!job) {
      running = false;
      return;
    }
    running = true;
    let done = false;
    job.start(job.item, () => {
      if (done) return;
      done = true;
      next();
    });
  };
  return (items, start) => {
    for (const item of items) pending.push({ item, start });
    if (!running) next();
  };
}

/** One-off run of a single batch through its own queue. */
export function runSequentially<T>(items: T[], start: (item: T, settled: () => void) => void): void {
  createSequentialQueue<T>()(items, start);
}

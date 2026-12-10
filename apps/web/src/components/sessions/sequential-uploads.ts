/**
 * Runs `start` for each item one at a time, in order: the next item starts only once the previous one has called its
 * `settled` callback (on success or failure, so one bad file never stops the rest). `settled` is idempotent.
 * The from-deck route numbers unnumbered files in finish order, so the client has to finish them in sorted order.
 */
export function runSequentially<T>(items: T[], start: (item: T, settled: () => void) => void): void {
  const step = (i: number) => {
    const item = items[i];
    if (i >= items.length || item === undefined) return;
    let done = false;
    start(item, () => {
      if (done) return;
      done = true;
      step(i + 1);
    });
  };
  step(0);
}

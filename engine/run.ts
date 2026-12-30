import type { Reason } from "../contract/explorer.ts";

/** Ends an operation without an answer. The reason is all that a reader learns. */
export class Stopped extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

const EVERY = 4096;

/** Lets long loops notice a deadline, or a reader who has gone away, without stopping the worker. */
export class Run {
  private untilCheck = EVERY;

  constructor(private readonly deadline = Infinity, private readonly cancelled = () => false) {}

  tick(steps = 1) {
    this.untilCheck -= steps;
    if (this.untilCheck > 0) return;
    this.untilCheck = EVERY;
    this.check();
  }

  check() {
    if (this.cancelled()) throw new Stopped("cancelled");
    if (performance.now() > this.deadline) throw new Stopped("timeout");
  }
}

/** Counts work, so that the same large question always stops at the same place. */
export class Budget {
  constructor(private left: number, private readonly run: Run) {}

  spend(steps = 1) {
    this.left -= steps;
    if (this.left < 0) throw new Stopped("budget");
    this.run.tick(steps);
  }
}

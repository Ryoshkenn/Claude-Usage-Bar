import { describe, expect, it } from "vitest";
import { createUsageRequestQueue } from "../background/usageRequestQueue";

interface Req {
  force: boolean;
  skipHistory: boolean;
  organizationId?: string;
  id: string;
}

// A fetch that only finishes when the test says so.
const controlledRun = () => {
  const started: string[] = [];
  const finish: Array<() => void> = [];
  const run = (request: Req) =>
    new Promise<string>((resolve) => {
      started.push(request.id);
      finish.push(() => resolve(request.id));
    });
  return { run, started, finish };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createUsageRequestQueue", () => {
  it("lets a plain refresh share the fetch already under way", async () => {
    const { run, started, finish } = controlledRun();
    const request = createUsageRequestQueue(run);
    const first = request({ force: false, skipHistory: true, id: "poll" });
    const second = request({ force: false, skipHistory: true, id: "hover" });
    await flush();
    finish[0]();
    expect(await first).toBe("poll");
    expect(await second).toBe("poll");
    expect(started).toEqual(["poll"]);
  });

  it("runs a message sample after the running fetch instead of folding it in", async () => {
    const { run, started, finish } = controlledRun();
    const request = createUsageRequestQueue(run);
    const poll = request({ force: false, skipHistory: true, id: "poll" });
    const send = request({ force: true, skipHistory: false, id: "send" });
    await flush();
    // The send's fetch waits for the poll's to finish.
    expect(started).toEqual(["poll"]);
    finish[0]();
    expect(await poll).toBe("poll");
    await flush();
    expect(started).toEqual(["poll", "send"]);
    finish[1]();
    expect(await send).toBe("send");
  });

  it("doesn't let a refresh for another organization share the running fetch", async () => {
    const { run, started, finish } = controlledRun();
    const request = createUsageRequestQueue(run);
    const poll = request({ force: false, skipHistory: true, organizationId: "org-a", id: "poll" });
    const same = request({ force: false, skipHistory: true, organizationId: "org-a", id: "same" });
    const switched = request({ force: false, skipHistory: true, organizationId: "org-b", id: "switch" });
    await flush();
    finish[0]();
    expect(await poll).toBe("poll");
    expect(await same).toBe("poll");
    await flush();
    finish[1]();
    expect(await switched).toBe("switch");
    expect(started).toEqual(["poll", "switch"]);
  });

  it("starts fresh once the queue has drained", async () => {
    const { run, started, finish } = controlledRun();
    const request = createUsageRequestQueue(run);
    const first = request({ force: false, skipHistory: true, id: "a" });
    await flush();
    finish[0]();
    await first;
    const second = request({ force: false, skipHistory: true, id: "b" });
    await flush();
    finish[1]();
    expect(await second).toBe("b");
    expect(started).toEqual(["a", "b"]);
  });

  it("keeps going after a fetch that fails", async () => {
    let calls = 0;
    const request = createUsageRequestQueue(async (_: Req) => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return "ok";
    });
    const failed = request({ force: false, skipHistory: true, id: "a" });
    const next = request({ force: true, skipHistory: true, id: "b" });
    await expect(failed).rejects.toThrow("offline");
    expect(await next).toBe("ok");
  });
});

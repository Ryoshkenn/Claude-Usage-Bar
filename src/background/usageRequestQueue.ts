// Usage refreshes arrive from every tab: a 2-minute poll, hovers, and one after
// each message send. A plain refresh can share a fetch already under way. A
// forced one, or one carrying a message sample for the history, must be answered
// by a fetch that starts after it was asked for: folded into a running fetch it
// would lose its sample, and that fetch may predate the send it's meant to
// measure. So those queue behind the running fetch instead. So does a refresh
// for another organization than the running fetch's: sharing would answer it
// about the wrong one.

export interface UsageRequest {
  force: boolean;
  skipHistory: boolean;
  organizationId?: string;
}

const canShare = (running: UsageRequest, request: UsageRequest): boolean =>
  !request.force &&
  request.skipHistory &&
  (request.organizationId === undefined || request.organizationId === running.organizationId);

export const createUsageRequestQueue = <Req extends UsageRequest, Res>(run: (request: Req) => Promise<Res>) => {
  // The last fetch started or queued, and what it was asked for.
  let latest: { request: Req; result: Promise<Res> } | null = null;

  return (request: Req): Promise<Res> => {
    const pending = latest;
    if (pending && canShare(pending.request, request)) {
      return pending.result;
    }
    const start = pending ? pending.result.then(() => undefined, () => undefined) : Promise.resolve();
    const result: Promise<Res> = start
      .then(() => run(request))
      .finally(() => {
        if (latest?.result === result) latest = null;
      });
    latest = { request, result };
    return result;
  };
};

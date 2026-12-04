// 个人 agent 的连接 · 第三期「做」: how a confirmed action reaches the executor route.
//
// The executors live in app/api/agent/execute/route.ts and that route answers to a signed-in
// person. An action the account holder confirmed in their personal agent has no browser session
// behind it — so lib/agentLink/act.ts builds a Request in this process, marks THAT OBJECT here,
// and calls the route's handler directly. The mark is object identity inside one process: no
// header, no body field and no cookie can produce it, so nothing arriving over the network can
// claim to be a connected agent's action (the same technique as linkedTurn.ts).
//
// No imports on purpose: the route and act.ts both read this file, and it must never pull either
// of them into the other's module graph.

export type LinkedExec = {
  /** the account the connection belongs to */
  userId: string
  /** its sign-in email (the executors use it to find the account's own tenancy) */
  email: string | null
  /**
   * A card that exists nowhere. The route runs its executor in preview mode: every check the real
   * run would make, the exact content it would send, and nothing sent, written or claimed.
   */
  dryRun?: Record<string, unknown> | null
}

const marks = new WeakMap<Request, LinkedExec>()

export function markLinkedExec(req: Request, ctx: LinkedExec): Request {
  marks.set(req, ctx)
  return req
}

export function linkedExecOf(req: Request): LinkedExec | null {
  return marks.get(req) ?? null
}

import "server-only";

// A tiny key-value store shared by every server instance: Upstash Redis over its REST API
// (added from the Vercel Marketplace, which sets KV_REST_API_URL / KV_REST_API_TOKEN, or the
// UPSTASH_REDIS_REST_* names). Without it (local dev, tests) an in-memory store stands in;
// that one is per instance, so limits are weaker but the code paths are the same.

/** An increment that creates its counter with a time-to-live (kept by later increments). */
export type Incr = { key: string; by: number; ttlSeconds: number };
/**
 * One step of `apply`. With `when`, it runs only if that key holds exactly that value; with `once`, only if that key
 * is absent (and then sets it). Without either, it always runs.
 */
export type Step = { when?: { key: string; value: string }; once?: { key: string; value: string; ttlSeconds: number }; incr: Incr[] };

export interface Kv {
  readonly shared: boolean;
  /** Adds `by` to an integer counter, creating it with a time-to-live; returns the new value. */
  incrBy(key: string, by: number, ttlSeconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  /** Sets a value. With `onlyIfAbsent`, returns false (and changes nothing) when the key exists. */
  set(key: string, value: string, opts?: { ttlSeconds?: number; onlyIfAbsent?: boolean }): Promise<boolean>;
  del(key: string): Promise<void>;
  /**
   * Writes `next` only if the current value is exactly `expected` (null = the key is absent); `next` null deletes the
   * key. Returns whether it wrote.
   */
  cas(key: string, expected: string | null, next: string | null): Promise<boolean>;
  /**
   * Runs the steps as one atomic operation (one Redis script): a "counted once" marker is never stored without its
   * counters, and a call whose answer was lost applied all of it or nothing, so calling again is safe. Returns
   * which steps ran.
   */
  apply(steps: Step[]): Promise<boolean[]>;
}

type Entry = { value: string; expires: number };

export class MemoryKv implements Kv {
  readonly shared = false;
  private data = new Map<string, Entry>();

  private live(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e && e.expires <= Date.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  async incrBy(key: string, by: number, ttlSeconds: number): Promise<number> {
    const e = this.live(key);
    const value = (e ? Number(e.value) : 0) + by;
    this.data.set(key, { value: String(value), expires: e?.expires ?? Date.now() + ttlSeconds * 1000 });
    return value;
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, opts: { ttlSeconds?: number; onlyIfAbsent?: boolean } = {}): Promise<boolean> {
    if (opts.onlyIfAbsent && this.live(key)) return false;
    this.data.set(key, { value, expires: opts.ttlSeconds ? Date.now() + opts.ttlSeconds * 1000 : Infinity });
    return true;
  }

  async del(key: string): Promise<void> {
    this.data.delete(key);
  }

  /** Tests only. */
  clear() {
    this.data.clear();
  }

  async cas(key: string, expected: string | null, next: string | null): Promise<boolean> {
    const cur = this.live(key)?.value ?? null;
    if (cur !== expected) return false;
    if (next === null) this.data.delete(key);
    else this.data.set(key, { value: next, expires: Infinity });
    return true;
  }

  async apply(steps: Step[]): Promise<boolean[]> {
    // No await between the steps: atomic within this instance.
    return steps.map((st) => {
      if (st.when && this.live(st.when.key)?.value !== st.when.value) return false;
      if (st.once) {
        if (this.live(st.once.key)) return false;
        this.data.set(st.once.key, { value: st.once.value, expires: Date.now() + st.once.ttlSeconds * 1000 });
      }
      for (const i of st.incr) {
        const e = this.live(i.key);
        this.data.set(i.key, { value: String((e ? Number(e.value) : 0) + i.by), expires: e?.expires ?? Date.now() + i.ttlSeconds * 1000 });
      }
      return true;
    });
  }
}

// Compare-and-set in one atomic step on the Redis server. ARGV[1] = "1" when a current value is expected; ARGV[4] = "1"
// deletes the key instead of writing ARGV[3].
const CAS_SCRIPT = `local cur = redis.call('GET', KEYS[1])
if ARGV[1] == '1' then
  if cur ~= ARGV[2] then return 0 end
elseif cur then
  return 0
end
if ARGV[4] == '1' then
  redis.call('DEL', KEYS[1])
else
  redis.call('SET', KEYS[1], ARGV[3])
end
return 1`;

// `apply` in one script, so Redis runs it atomically. Keys come in order (each step: its `when` key and its `once`
// key, if any, then its counters); ARGV = number of steps, then per step: 1 + value (with `when`) or 0, 1 + value +
// TTL (with `once`) or 0, the number of counters, and per counter its increment and TTL.
const APPLY_SCRIPT = `local a, k, ran = 2, 1, {}
for s = 1, tonumber(ARGV[1]) do
  local go = true
  if ARGV[a] == '1' then
    go = redis.call('GET', KEYS[k]) == ARGV[a + 1]
    k, a = k + 1, a + 2
  else
    a = a + 1
  end
  if ARGV[a] == '1' then
    if go then
      go = redis.call('SET', KEYS[k], ARGV[a + 1], 'EX', ARGV[a + 2], 'NX') and true or false
    end
    k, a = k + 1, a + 3
  else
    a = a + 1
  end
  local n = tonumber(ARGV[a])
  a = a + 1
  for i = 1, n do
    if go then
      redis.call('SET', KEYS[k], 0, 'EX', ARGV[a + 1], 'NX')
      redis.call('INCRBY', KEYS[k], ARGV[a])
    end
    k, a = k + 1, a + 2
  end
  ran[s] = go and 1 or 0
end
return ran`;

export class RestKv implements Kv {
  readonly shared = true;
  constructor(
    private url: string,
    private token: string,
    private fetcher: typeof fetch = fetch,
  ) {}

  private async pipeline(commands: (string | number)[][]): Promise<unknown[]> {
    const r = await this.fetcher(`${this.url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands.map((c) => c.map(String))),
      cache: "no-store",
    });
    if (!r.ok) throw new Error(`kv ${r.status}`);
    const out = (await r.json()) as { result?: unknown; error?: string }[];
    const failed = out.find((x) => x.error);
    if (failed) throw new Error(`kv: ${failed.error}`);
    return out.map((x) => x.result);
  }

  async incrBy(key: string, by: number, ttlSeconds: number): Promise<number> {
    // Create the counter with its time-to-live first (NX: only if absent); INCRBY keeps that TTL,
    // so a daily counter really resets once a day.
    const [, value] = await this.pipeline([
      ["SET", key, 0, "EX", ttlSeconds, "NX"],
      ["INCRBY", key, by],
    ]);
    return Number(value);
  }

  async get(key: string): Promise<string | null> {
    const [value] = await this.pipeline([["GET", key]]);
    return value === null || value === undefined ? null : String(value);
  }

  async set(key: string, value: string, opts: { ttlSeconds?: number; onlyIfAbsent?: boolean } = {}): Promise<boolean> {
    const cmd: (string | number)[] = ["SET", key, value];
    if (opts.ttlSeconds) cmd.push("EX", opts.ttlSeconds);
    if (opts.onlyIfAbsent) cmd.push("NX");
    const [result] = await this.pipeline([cmd]);
    return result === "OK";
  }

  async del(key: string): Promise<void> {
    await this.pipeline([["DEL", key]]);
  }

  async cas(key: string, expected: string | null, next: string | null): Promise<boolean> {
    const [result] = await this.pipeline([["EVAL", CAS_SCRIPT, 1, key, expected === null ? "0" : "1", expected ?? "", next ?? "", next === null ? "1" : "0"]]);
    return Number(result) === 1;
  }

  async apply(steps: Step[]): Promise<boolean[]> {
    const keys: string[] = [];
    const args: (string | number)[] = [steps.length];
    for (const st of steps) {
      if (st.when) {
        keys.push(st.when.key);
        args.push(1, st.when.value);
      } else args.push(0);
      if (st.once) {
        keys.push(st.once.key);
        args.push(1, st.once.value, st.once.ttlSeconds);
      } else args.push(0);
      args.push(st.incr.length);
      for (const i of st.incr) {
        keys.push(i.key);
        args.push(i.by, i.ttlSeconds);
      }
    }
    const [result] = await this.pipeline([["EVAL", APPLY_SCRIPT, keys.length, ...keys, ...args]]);
    return (result as unknown[]).map((x) => Number(x) === 1);
  }
}

let store: Kv | null = null;

/** The shared store's URL and token, or null when either is missing (then kv() is per-instance memory). */
export function kvCredentials(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

export function kv(): Kv {
  if (store) return store;
  const c = kvCredentials();
  store = c ? new RestKv(c.url, c.token) : new MemoryKv();
  return store;
}

/** The in-memory store, used when the shared one is down so a Redis outage never takes the site offline. */
export const fallbackKv = new MemoryKv();

/** Tests swap the store. */
export function setKvForTests(next: Kv | null) {
  store = next;
}

import "server-only";

// A tiny key-value store shared by every server instance: Upstash Redis over its REST API
// (added from the Vercel Marketplace, which sets KV_REST_API_URL / KV_REST_API_TOKEN, or the
// UPSTASH_REDIS_REST_* names). Without it (local dev, tests) an in-memory store stands in;
// that one is per instance, so limits are weaker but the code paths are the same.

export interface Kv {
  readonly shared: boolean;
  /** Adds `by` to an integer counter, creating it with a time-to-live; returns the new value. */
  incrBy(key: string, by: number, ttlSeconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  /** Sets a value. With `onlyIfAbsent`, returns false (and changes nothing) when the key exists. */
  set(key: string, value: string, opts?: { ttlSeconds?: number; onlyIfAbsent?: boolean }): Promise<boolean>;
  del(key: string): Promise<void>;
  /** Writes `next` only if the current value is exactly `expected` (null = the key is absent). Returns whether it wrote. */
  cas(key: string, expected: string | null, next: string): Promise<boolean>;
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

  async cas(key: string, expected: string | null, next: string): Promise<boolean> {
    const cur = this.live(key)?.value ?? null;
    if (cur !== expected) return false;
    this.data.set(key, { value: next, expires: Infinity });
    return true;
  }
}

// Compare-and-set in one atomic step on the Redis server. ARGV[1] = "1" when a current value is expected.
const CAS_SCRIPT = `local cur = redis.call('GET', KEYS[1])
if ARGV[1] == '1' then
  if cur ~= ARGV[2] then return 0 end
elseif cur then
  return 0
end
redis.call('SET', KEYS[1], ARGV[3])
return 1`;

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

  async cas(key: string, expected: string | null, next: string): Promise<boolean> {
    const [result] = await this.pipeline([["EVAL", CAS_SCRIPT, 1, key, expected === null ? "0" : "1", expected ?? "", next]]);
    return Number(result) === 1;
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

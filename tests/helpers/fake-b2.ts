import { vi } from "vitest";

// A tiny in-memory B2 (S3 API) for tests: versioned objects, copies, deletes by version, paginated listings.
// Use with: vi.mock("@aws-sdk/client-s3", () => fakeS3Module(bucket)); vi.mock("@aws-sdk/s3-request-presigner", ...)

export type Version = { Key: string; VersionId: string; marker?: boolean };

export function fakeBucket() {
  let n = 0;
  const versions: Version[] = [];
  const add = (Key: string, count = 1, marker = false) => {
    for (let i = 0; i < count; i++) versions.push({ Key, VersionId: `v${++n}`, marker });
  };
  const keys = () => [...new Set(versions.map((v) => v.Key))].sort();
  const count = (prefix = "") => versions.filter((v) => v.Key.startsWith(prefix)).length;
  /** Runs once while the next copy is in flight (source read, copy not landed yet), to interleave other work. */
  const hooks: {
    beforeCopy: (() => Promise<void>) | null;
    failDeletes: number;
    /** Runs once, at the next delete (an erase pass is under way), to interleave other work. */
    beforeDelete: (() => Promise<void>) | null;
    /** Runs for every copy, before its source is read ("read") and before it lands ("write"); until cleared. */
    copy: ((key: string, stage: "read" | "write") => Promise<void>) | null;
  } = { beforeCopy: null, failDeletes: 0, beforeDelete: null, copy: null };
  return { versions, add, keys, count, hooks };
}

export type FakeBucket = ReturnType<typeof fakeBucket>;

export const B2_ENV = { B2_KEY_ID: "key", B2_APPLICATION_KEY: "secret", B2_BUCKET: "bucket", B2_ENDPOINT: "s3.us-east-005.backblazeb2.com" };

export function fakeS3Module(b: FakeBucket, pageSize = 2) {
  class Command {
    constructor(public input: Record<string, string | undefined>) {}
  }
  class PutObjectCommand extends Command {}
  class GetObjectCommand extends Command {}
  class CopyObjectCommand extends Command {}
  class DeleteObjectCommand extends Command {}
  class ListObjectVersionsCommand extends Command {}
  const send = vi.fn(async (c: Command) => {
    const i = c.input;
    if (c instanceof PutObjectCommand) b.add(i.Key!);
    else if (c instanceof CopyObjectCommand) {
      const src = i.CopySource!.slice(i.Bucket!.length + 1);
      await b.hooks.copy?.(i.Key!, "read");
      if (!b.versions.some((v) => v.Key === src && !v.marker)) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      // The source was read; other work may run before the copy lands.
      const hook = b.hooks.beforeCopy;
      b.hooks.beforeCopy = null;
      if (hook) await hook();
      await b.hooks.copy?.(i.Key!, "write");
      b.add(i.Key!);
    } else if (c instanceof DeleteObjectCommand) {
      const hook = b.hooks.beforeDelete;
      b.hooks.beforeDelete = null;
      if (hook) await hook();
      if (b.hooks.failDeletes > 0) {
        b.hooks.failDeletes--;
        throw Object.assign(new Error("ServiceUnavailable"), { name: "ServiceUnavailable" });
      }
      const at = b.versions.findIndex((v) => v.Key === i.Key && v.VersionId === i.VersionId);
      if (at >= 0) b.versions.splice(at, 1);
    } else if (c instanceof ListObjectVersionsCommand) {
      const all = b.versions.filter((v) => v.Key.startsWith(i.Prefix ?? "")).sort((x, y) => (x.Key + x.VersionId).localeCompare(y.Key + y.VersionId));
      const from = i.KeyMarker ? all.findIndex((v) => v.Key === i.KeyMarker && v.VersionId === i.VersionIdMarker) + 1 : 0;
      const page = all.slice(from, from + pageSize);
      const last = page.at(-1);
      const more = from + pageSize < all.length;
      return {
        Versions: page.filter((v) => !v.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
        DeleteMarkers: page.filter((v) => v.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
        IsTruncated: more,
        NextKeyMarker: more ? last?.Key : undefined,
        NextVersionIdMarker: more ? last?.VersionId : undefined,
      };
    }
    return {};
  });
  class S3Client {
    send = send;
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, CopyObjectCommand, DeleteObjectCommand, ListObjectVersionsCommand, send };
}

/** Signed URLs that show what was signed. */
export const fakePresigner = () => ({
  getSignedUrl: async (_c: unknown, cmd: { input: Record<string, string | undefined> }, o: { expiresIn: number }) =>
    `https://signed.test/${cmd.input.Key}?ttl=${o.expiresIn}${cmd.input.ResponseContentDisposition ? `&cd=${encodeURIComponent(cmd.input.ResponseContentDisposition)}` : ""}`,
});

/** One bucket shared by a test file and its mocked S3 module (empty it in beforeEach). */
export const shared = fakeBucket();

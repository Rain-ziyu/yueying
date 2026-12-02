import { api, endpoint, type Member } from "./api";

// Requests are synthetic same-origin cache keys. Signed URLs and room tokens are never stored here.
async function fileKey(m: Member, asset: string) {
  const scope = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([endpoint, m.room, m.accountId || m.token]),
    ),
  );
  const hex = Array.from(new Uint8Array(scope), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return new URL(
    "./.offline/" + hex + "/" + encodeURIComponent(asset),
    location.href,
  ).href;
}
const cacheName = "yueying-videos-v1";
export async function offlineFile(m: Member, asset: string) {
  if (!globalThis.caches) return;
  const cache = await caches.open(cacheName);
  const response = await cache.match(await fileKey(m, asset));
  return response?.blob();
}
export async function hasOffline(m: Member, asset: string) {
  if (!globalThis.caches) return false;
  return !!(await (
    await caches.open(cacheName)
  ).match(await fileKey(m, asset)));
}
export async function removeOffline(m: Member, asset: string) {
  return (await caches.open(cacheName)).delete(await fileKey(m, asset));
}
export async function saveOffline(
  m: Member,
  asset: string,
  signal: AbortSignal,
  progress: (bytes: number, total: number) => void,
) {
  if (!globalThis.caches) throw Error("此浏览器无法保存离线片源");
  const { url, bytes } = await api<{ url: string; bytes?: number }>(
    "assets/" + asset + "/play",
    m,
    undefined,
    signal,
  );
  const res = await fetch(url, {
    signal,
    cache: "no-store",
    credentials: "omit",
  });
  if (!res.ok || res.status !== 200 || !res.body)
    throw Error("无法完整下载视频");
  const expected = bytes || Number(res.headers.get("Content-Length"));
  if (!Number.isSafeInteger(expected) || expected <= 0)
    throw Error("无法确认视频长度");
  let received = 0;
  progress(0, expected);
  const checked = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctrl) {
        received += chunk.byteLength;
        if (received > expected) throw Error("视频长度发生变化");
        ctrl.enqueue(chunk);
        progress(received, expected);
      },
      flush() {
        if (received !== expected) throw Error("视频下载不完整");
      },
    }),
    { signal },
  );
  const cache = await caches.open(cacheName);
  await cache.put(
    await fileKey(m, asset),
    new Response(checked, {
      headers: {
        "Content-Type": res.headers.get("Content-Type") || "video/mp4",
      },
    }),
  );
}

type SharedChunk =
  | { waiting: true }
  | {
      url: string;
      bytes: number;
      start: number;
      total: number;
      range: boolean;
      digest: string;
    };
async function waitForChunk(signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, 2000);
    signal.addEventListener("abort", stop, { once: true });
  });
}
export async function saveShared(
  m: Member,
  asset: string,
  size: number,
  signal: AbortSignal,
  progress: (bytes: number, total: number) => void,
) {
  if (!globalThis.caches) throw Error("此浏览器无法保存离线片源");
  let n = 1,
    done = 0;
  const cache = await caches.open(cacheName);
  const key = await fileKey(m, asset);
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let descriptor = await api<SharedChunk>(
        `assets/${asset}/chunks/${n}`,
        m,
        undefined,
        signal,
      );
      while ("waiting" in descriptor) {
        await waitForChunk(signal);
        descriptor = await api<SharedChunk>(
          `assets/${asset}/chunks/${n}`,
          m,
          undefined,
          signal,
        );
      }
      const part = descriptor;
      if (
        part.start !== done ||
        part.total !== size ||
        part.bytes <= 0 ||
        part.bytes > 16 * 1024 * 1024 ||
        done + part.bytes > size
      )
        throw Error("片源分片信息发生变化");
      const res = await fetch(part.url, {
        signal,
        credentials: "omit",
        cache: "no-store",
        headers: part.range
          ? { Range: `bytes=${done}-${done + part.bytes - 1}` }
          : {},
      });
      if (!res.ok || (part.range && res.status !== 206) || !res.body) {
        await res.body?.cancel();
        throw Error("分片下载失败，请重试");
      }
      const bytes = new Uint8Array(part.bytes);
      const reader = res.body.getReader();
      let offset = 0;
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (offset + next.value.length > bytes.length) {
          await reader.cancel();
          throw Error("分片超过预期长度");
        }
        bytes.set(next.value, offset);
        offset += next.value.length;
      }
      if (offset !== bytes.length) throw Error("分片不完整");
      const checksum = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
      if (checksum !== part.digest) throw Error("分片校验失败");
      signal.throwIfAborted();
      controller.enqueue(bytes);
      done += bytes.length;
      n++;
      progress(done, size);
      if (done === size) controller.close();
    },
  });
  await cache.put(
    key,
    new Response(stream, { headers: { "Content-Type": "video/mp4" } }),
  );
}

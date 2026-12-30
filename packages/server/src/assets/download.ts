/** Fetch a picture that somebody gives by its address. Repeats what failed for a moment. */
export async function download(url: string, opts: { attempts?: number; timeoutMs?: number } = {}): Promise<{ bytes: Uint8Array; mime: string | undefined }> {
  const attempts = opts.attempts ?? 4;
  for (let attempt = 1; ; attempt++) {
    let failure: Error;
    let again = true;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000) });
      if (res.ok) {
        const mime = res.headers.get('content-type')?.split(';')[0]?.trim();
        return { bytes: new Uint8Array(await res.arrayBuffer()), mime: mime && mime !== 'application/octet-stream' ? mime : undefined };
      }
      failure = new Error(`HTTP ${res.status} from ${url}`);
      again = res.status === 429 || res.status === 408 || res.status >= 500;
    } catch (e) {
      failure = e as Error;
    }
    if (!again || attempt === attempts) throw failure;
    await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** (attempt - 1)));
  }
}

import { useLayoutEffect, useState } from "react";

export function createPreviewBatch<T>(publish: (preview: Partial<T> | null) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let preview: Partial<T> | null = null;
  let generation = 0;

  function discard() {
    generation++;
    clearTimeout(timer);
    timer = undefined;
    preview = null;
  }

  function flush() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    publish(preview);
  }

  function begin() {
    const attempt = ++generation;
    return (patch: Partial<T>) => {
      // Parallel requests from a previous login may still finish after reset.
      if (attempt !== generation) return;
      preview = { ...preview, ...patch };
      timer ??= setTimeout(flush, 160);
    };
  }

  function clear() {
    discard();
    publish(null);
  }

  return { begin, clear, discard, flush };
}

export function useBatchedPreview<T>() {
  const [preview, setPreview] = useState<Partial<T> | null>(null);
  const [batch] = useState(() => createPreviewBatch<T>(setPreview));
  useLayoutEffect(() => batch.discard, [batch]);
  return [preview, batch] as const;
}

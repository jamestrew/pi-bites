/** Bound pending work and let storage failures affect measurement only. */
export function createRecordQueue<T>(write: (file: string, records: T[]) => Promise<void>) {
  const pending: { file: string; record: T }[] = [];
  let running = false;
  async function drain() {
    while (pending.length) {
      const batches = new Map<string, T[]>();
      for (const { file, record } of pending.splice(0, 128)) {
        const batch = batches.get(file) ?? [];
        batch.push(record);
        batches.set(file, batch);
      }
      for (const [file, batch] of batches) {
        try {
          await write(file, batch);
        } catch {
          // Unwritable storage and dropped batches reduce report coverage.
        }
      }
    }
    running = false;
  }
  return (file: string, record: T): void => {
    if (pending.length >= 4096) return;
    pending.push({ file, record });
    if (running) return;
    running = true;
    setImmediate(() => void drain());
  };
}

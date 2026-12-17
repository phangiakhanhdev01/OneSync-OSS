// Coalesce events from the first notification, not the last. Never start
// another read before its predecessor completes; keep one trailing refresh.
export function createRefreshQueue(read: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let dirty = false
  let disposed = false
  const schedule = (delay = 250) => {
    if (disposed) return
    dirty = true
    if (running || timer !== undefined) return
    timer = setTimeout(async () => {
      timer = undefined
      dirty = false
      running = true
      try {
        await read()
      } finally {
        running = false
        if (dirty) schedule()
      }
    }, delay)
  }
  return {
    schedule,
    dispose() {
      disposed = true
      if (timer !== undefined) clearTimeout(timer)
    },
  }
}

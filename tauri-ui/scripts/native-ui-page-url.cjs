function isOneSyncPageUrl(value, isDevMode) {
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }

  if (url.username || url.password) return false
  if (isDevMode) return url.origin === 'http://localhost:5173'

  // The custom protocol has an opaque URL.origin, so validate its components.
  return (
    (url.protocol === 'tauri:' && url.hostname === 'localhost' && url.port === '') ||
    url.origin === 'http://tauri.localhost'
  )
}

module.exports = { isOneSyncPageUrl }

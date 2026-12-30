export interface PwaUpdateController {
  applyUpdate: () => void
  checkForUpdate: () => void
  dispose: () => void
}

function isWebPwaBuild(): boolean {
  try {
    return typeof __CHATONE_IS_WEB_BUILD__ !== 'undefined' && __CHATONE_IS_WEB_BUILD__ === true
  } catch {
    return false
  }
}

export function registerPwaServiceWorker(opts: {
  onUpdateReady: (applyUpdate: () => void) => void
  onOfflineReady?: () => void
}): PwaUpdateController {
  const noop: PwaUpdateController = {
    applyUpdate: () => {},
    checkForUpdate: () => {},
    dispose: () => {}
  }
  if (!isWebPwaBuild()) return noop
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return noop
  if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return noop
  }

  const hadControllerRef = { value: Boolean(navigator.serviceWorker.controller) }
  let registration: ServiceWorkerRegistration | null = null
  let refreshing = false
  let disposed = false
  let updateTimer: number | null = null

  const applyUpdate = () => {
    if (registration?.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' })
    } else {
      window.location.reload()
    }
  }

  const checkForUpdate = () => {
    if (!registration) return
    void registration.update().catch(() => {})
  }

  const notifyWaiting = (worker: ServiceWorker | null) => {
    if (!disposed && worker) {
      opts.onUpdateReady(applyUpdate)
    }
  }

  const onControllerChange = () => {
    if (!hadControllerRef.value) {
      // First-time SW activation claiming an uncontrolled client; avoid forced reload mid-interaction
      hadControllerRef.value = true
      return
    }
    if (refreshing) return
    refreshing = true
    window.location.reload()
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      checkForUpdate()
    }
  }

  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)
  document.addEventListener('visibilitychange', onVisibilityChange)

  const register = () => {
    if (disposed) return
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then((reg) => {
        if (disposed) return
        registration = reg
        if (reg.waiting && navigator.serviceWorker.controller) {
          notifyWaiting(reg.waiting)
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing
          if (!installing) return
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed') {
              if (navigator.serviceWorker.controller) {
                notifyWaiting(reg.waiting ?? installing)
              } else {
                opts.onOfflineReady?.()
              }
            }
          })
        })
        updateTimer = window.setInterval(checkForUpdate, 6 * 60 * 60 * 1000)
      })
      .catch(() => {
        // Ignore registration errors in restricted browser contexts
      })
  }

  if (document.readyState === 'complete') {
    register()
  } else {
    window.addEventListener('load', register, { once: true })
  }

  return {
    applyUpdate,
    checkForUpdate,
    dispose: () => {
      disposed = true
      if (updateTimer !== null) window.clearInterval(updateTimer)
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }
}

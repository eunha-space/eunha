// Web push for the signed-in account whose scope (`/push/<id>/`) this worker
// was registered under; see lib/browser-push.ts.

self.addEventListener('push', (event) => {
  if (!event.data) return
  let payload
  try {
    payload = event.data.json()
  } catch {
    return
  }
  if (typeof payload.title !== 'string') return
  event.waitUntil(self.registration.showNotification(payload.title, {
    body: typeof payload.body === 'string' ? payload.body : '',
    // The sender's avatar, as Mastodon's own worker shows it.
    icon: typeof payload.icon === 'string' && payload.icon ? payload.icon : undefined,
    // One alert per notification, so a retried delivery replaces the first.
    tag: payload.notification_id ? `notification-${payload.notification_id}` : undefined,
    lang: typeof payload.preferred_locale === 'string' ? payload.preferred_locale : undefined,
  }))
})

// Back to the app where it already is, installed or in a tab, rather than a
// second copy of it: the open window goes to the notifications and comes
// forward. Only with none open is a new one opened.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL('/notifications', self.location.origin).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
    if (open) {
      await open.focus()
      if ('navigate' in open && open.url !== target) {
        try {
          await open.navigate(target)
        } catch {
          // A window this worker does not control cannot be sent anywhere;
          // brought forward is the best it can do.
        }
      }
      return
    }
    await self.clients.openWindow(target)
  })())
})

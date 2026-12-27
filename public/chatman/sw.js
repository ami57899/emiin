'use strict';

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }

  event.waitUntil((async () => {
    const url = new URL(payload.url || '/chatman/', self.location.origin);
    if (url.origin !== self.location.origin || !url.pathname.startsWith('/chatman/')) {
      url.pathname = '/chatman/';
      url.search = '';
      url.hash = '';
    }
    await self.registration.showNotification(payload.title || 'ChatMan', {
      body: payload.body || 'У тебя новое сообщение.',
      icon: '/chatman/favicon.svg',
      badge: '/chatman/favicon.svg',
      data: { url: `${url.pathname}${url.search}${url.hash}` },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const targetUrl = new URL(event.notification.data?.url || '/chatman/', self.location.origin);
    const target = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      if ('navigate' in client) await client.navigate(target);
      return client.focus();
    }
    return self.clients.openWindow(target);
  })());
});

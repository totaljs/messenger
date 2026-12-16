// Messenger: notifications of new messages when the app is not open (Web Push). Nothing is cached:
// the app always comes from the server.

self.addEventListener('install', function() {
	self.skipWaiting();
});

self.addEventListener('activate', function(e) {
	e.waitUntil(self.clients.claim());
});

self.addEventListener('push', function(e) {

	var data = {};
	try {
		data = e.data ? e.data.json() : {};
	} catch (err) {
		data = { title: 'Messenger', body: e.data ? e.data.text() : '' };
	}

	// A window that shows the app already plays its own sound and counts the message
	e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
		for (var i = 0; i < list.length; i++) {
			if (list[i].visibilityState === 'visible')
				return;
		}
		return self.registration.showNotification(data.title || 'Messenger', {
			body: data.body || '',
			icon: '/icon-192.png',
			badge: '/icon-192.png',
			tag: data.tag || undefined,
			renotify: !!data.tag,
			data: { url: data.url || '/' }
		});
	}));
});

self.addEventListener('notificationclick', function(e) {

	e.notification.close();
	var url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;

	e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
		for (var i = 0; i < list.length; i++) {
			var client = list[i];
			if (client.url.indexOf(self.location.origin) === 0 && 'focus' in client) {
				client.postMessage({ type: 'open', url: url });
				return client.focus();
			}
		}
		return self.clients.openWindow(url);
	}));
});

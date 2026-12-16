// Messenger: the state of the app in the browser.
// The server sends the people, the channels and the state of the conversations through the WebSocket ("init"),
// then every change. "common" is the global model the screens bind to.

var common = {};

common.me = null;
common.users = [];
common.channels = [];
common.threads = {};       // targetid → { unread, isrecent, isunsubscribed, dtmute }
common.current = null;     // the open conversation { kind, id, item }
common.page = '';
common.nav = { channels: [], users: [] };
common.menu = [];
common.unread = 0;
common.online = null;
common.volume = localStorage.getItem('messenger.sounds') === '0' ? 0 : 50;
common.notifications = localStorage.getItem('messenger.notifications') === '1' && W.Notification && Notification.permission === 'granted';
common.openplatform = NAV.query.openplatform || '';

(function() {
	var openplatform = common.openplatform ? ('?openplatform=' + encodeURIComponent(common.openplatform)) : '';
	// Never empty: an empty variable is not replaced in the addresses
	ENV('openplatform', openplatform || '?');
	DEF.api = '/api/' + openplatform;
})();

// ==================================
// Helpers for templates
// ==================================

var AVATAR_COLORS = ['#1E6FD9', '#0F8A5F', '#B4580B', '#8E3BC2', '#C2255C', '#0B7A8A', '#5B6B00', '#A23B2A'];
var AVATARS = {};

// A person without a photo gets the avatar of the UserAvatar component: drawn once from the id (the same person
// always has the same avatar, even with another name) in the style the person chose (empty: chosen from the id)
// and kept as an image for every list and bubble. "variant" draws another style (the choice in My account).
FUNC.avatarurl = function(user, variant) {

	if (!user || !user.id)
		return '';

	if (variant == null && user.photo && (/^(\/photos\/|https?:\/\/)/).test(user.photo))
		return user.photo;

	if (variant == null)
		variant = user.avatar || '';

	var key = user.id + '|' + variant;
	if (AVATARS[key])
		return AVATARS[key];

	var com = $('.avatar-factory').component();
	if (!com || !com.setter) {
		// The component is not ready yet: the lists are drawn again when it is
		setTimeout2('avatarsready', function() {
			if ($('.avatar-factory').component()) {
				FUNC.nav && common.me && FUNC.nav();
				EMIT('messenger.avatars');
			}
		}, 300);
		return '';
	}

	com.config.variant = variant;
	com.setter(user.id);
	com.config.variant = '';
	// The style UserAvatar chose from the id, for a person who has not chosen one
	if (!variant)
		AVATARS[user.id + '|style'] = com.dom.getAttribute('data-variant') || '';
	var svg = com.dom.innerHTML;
	if (svg.indexOf('<svg') === -1)
		return '';

	AVATARS[key] = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
	return AVATARS[key];
};

// The style of the avatar of a person: the chosen one, or the one UserAvatar chose from the id
FUNC.avatarstyle = function(user) {
	if (user.avatar)
		return user.avatar;
	if (AVATARS[user.id + '|style'] == null)
		FUNC.avatarurl(user, '');
	return AVATARS[user.id + '|style'] || '';
};

FUNC.avatar = function(user, size) {

	if (!user)
		return '';

	size = size || 32;
	var name = user.name || '';
	var url = FUNC.avatarurl(user);

	if (url)
		return '<img src="{0}" class="avatar" width="{1}" height="{1}" alt="" loading="lazy" />'.format(url.encode(), size);

	var arr = name.trim().split(/\s+/);
	var initials = ((arr[0] || '').substring(0, 1) + (arr[1] || '').substring(0, 1)).toUpperCase();
	var sum = 0;
	for (var i = 0; i < (user.id || '').length; i++)
		sum += user.id.charCodeAt(i);
	return '<span class="avatar avatar-initials" style="width:{1}px;height:{1}px;line-height:{1}px;font-size:{2}px;background-color:{3}" aria-hidden="true">{0}</span>'.format(initials.encode(), size, Math.round(size * 0.4), AVATAR_COLORS[sum % AVATAR_COLORS.length]);
};

Thelpers.avatar = function(user, size) {
	return FUNC.avatar(user, size);
};

FUNC.user = function(id) {
	return common.users.findItem('id', id);
};

// Markdown → safe HTML: the parser encodes the tags, this removes every attribute and address that could run a script
var SAFE_TAGS = { A: 1, B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, DEL: 1, CODE: 1, PRE: 1, P: 1, BR: 1, UL: 1, OL: 1, LI: 1, BLOCKQUOTE: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, HR: 1, TABLE: 1, THEAD: 1, TBODY: 1, TR: 1, TH: 1, TD: 1, IMG: 1, SPAN: 1, DIV: 1, SUP: 1, SUB: 1 };
var SAFE_ATTRS = { href: 1, src: 1, alt: 1, title: 1, class: 1, target: 1, rel: 1, loading: 1 };
var SAFE_URL = /^(https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i;

FUNC.sanitize = function(html) {

	var template = document.createElement('template');
	template.innerHTML = html;

	var walk = function(node) {
		var children = Array.prototype.slice.call(node.children);
		for (var el of children) {

			if (!SAFE_TAGS[el.tagName]) {
				el.replaceWith(document.createTextNode(el.textContent));
				continue;
			}

			for (var attr of Array.prototype.slice.call(el.attributes)) {
				var name = attr.name.toLowerCase();
				if (!SAFE_ATTRS[name] || ((name === 'href' || name === 'src') && !SAFE_URL.test(attr.value.trim())))
					el.removeAttribute(attr.name);
			}

			if (el.tagName === 'A') {
				el.setAttribute('target', '_blank');
				el.setAttribute('rel', 'noopener noreferrer nofollow');
			}

			walk(el);
		}
	};

	walk(template.content);
	return template.innerHTML;
};

// Mentions are written as @[Name](id) by the composer
var REG_MENTION = /@\[((?:\\.|[^\]\\])*)\]\(((?:\\.|[^)\\])*)\)/g;

FUNC.mentionstext = function(body) {
	return (body || '').replace(REG_MENTION, function(text, name) {
		return '@' + name.replace(/\\(.)/g, '$1');
	});
};

// One message as plain text for the previews (pins, replies, notifications, search): without the marks of Markdown
FUNC.plaintext = function(body) {
	return FUNC.mentionstext(body)
		.replace(/```[^\n]*\n?/g, '')
		.replace(/`([^`]*)`/g, '$1')
		.replace(/(\*\*|__)(.+?)\1/g, '$2')
		.replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2')
		.replace(/~~(.+?)~~/g, '$1')
		.replace(/^\s*(?:[-*+]|\d+\.|>|#{1,6})\s+/gm, '')
		.replace(/\[([^\]]*)\]\((?:[^)]*)\)/g, '$1');
};

FUNC.markdown = function(body) {

	var mentions = [];

	// The mentions are replaced by markers before Markdown, so the parser does not see them as links
	body = (body || '').replace(REG_MENTION, function(text, name, id) {
		mentions.push({ name: name.replace(/\\(.)/g, '$1'), id: id.replace(/\\(.)/g, '$1') });
		return '\u0001' + (mentions.length - 1) + '\u0002';
	});

	// A message of one or a few emoji is shown bigger
	if ((/^(\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s){1,12}$/u).test(body) && !(/^[\d#*\s]+$/).test(body))
		return '<div class="message-emoji">{0}</div>'.format(body.encode());

	var html = body.markdown({ noredraw: true, urlify: true, html: null, headlines: false, sections: false, footnotes: false, keywords: false, icons: false, charts: false });

	// The parser hides the blocks of code until a later redraw that the chat does not do
	html = FUNC.sanitize(html.replace(/(class="markdown-code[^"]*?) hidden"/g, '$1"'));

	return html.replace(/\u0001(\d+)\u0002/g, function(text, index) {
		var mention = mentions[+index];
		var me = common.me && mention.id === common.me.id;
		return '<span class="mention{1}">@{0}</span>'.format(mention.name.encode(), me ? ' mention-me' : '');
	});
};

// One line of plain text with "…" after the given length
FUNC.shorten = function(text, length) {
	text = (text || '').replace(/\s+/g, ' ').trim();
	return text.length > length ? text.substring(0, length - 1).trim() + '…' : text;
};

// "Ana, Marek and Lucía" in the language of the page
FUNC.listformat = function(names) {
	try {
		return new Intl.ListFormat(DEF.language || document.documentElement.lang || undefined, { type: 'conjunction' }).format(names);
	} catch (e) {
		return names.join(', ');
	}
};

FUNC.filesize = function(size) {
	if (!size)
		return '';
	if (size < 1024)
		return size + ' B';
	if (size < 1024 * 1024)
		return (size / 1024).floor(1) + ' kB';
	return (size / 1024 / 1024).floor(1) + ' MB';
};

FUNC.isimage = function(file) {
	return (/\.(png|jpe?g|gif|webp)$/i).test(file.url);
};

FUNC.day = function(date) {
	var today = new Date();
	var yesterday = today.add('-1 day');
	var format = function(d) {
		return d.format('yyyyMMdd');
	};
	if (format(date) === format(today))
		return TEXTS.today;
	if (format(date) === format(yesterday))
		return TEXTS.yesterday;
	try {
		return date.toLocaleDateString(DEF.language || undefined, { weekday: 'long', day: 'numeric', month: 'long', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
	} catch (e) {
		return date.format('dd.MM.yyyy');
	}
};

// ==================================
// Real time
// ==================================

ON('online', function(value) {
	SET('common.online', value);
	value && common.current && FUNC.wssend({ type: 'open', kind: common.current.kind, targetid: common.current.id, visible: !document.hidden });
});

FUNC.wssend = function(msg) {
	SETTER('websocket/send', msg);
};

ON('message', function(msg) {

	switch (msg.type) {

		case 'init':
			FUNC.loaded();
			TAPI('Threads|count', function(response) {
				common.followunread = response && response.unread || 0;
				FUNC.menu();
			});
			common.threads = {};
			for (var thread of msg.threads)
				common.threads[thread.targetid] = thread;
			FUNC.directory(msg);
			EMIT('messenger.ready');
			break;

		case 'directory':
			FUNC.directory(msg);
			break;

		case 'online':
			var user = FUNC.user(msg.id);
			if (user) {
				user.online = msg.online;
				FUNC.nav();
				EMIT('messenger.online', user);
			}
			break;

		case 'thread':
			common.threads[msg.thread.targetid] = msg.thread;
			FUNC.nav();
			break;

		case 'message':
			FUNC.incoming(msg.message, msg.edited);
			break;

		case 'reaction':
			EMIT('messenger.reaction', msg);
			break;

		case 'read':
			EMIT('messenger.read', msg);
			break;

		case 'preview':
			EMIT('messenger.preview', msg);
			break;

		case 'pin':
			EMIT('messenger.pin', msg);
			break;

		case 'replies':
			EMIT('messenger.replies', msg);
			break;

		case 'remove':
			EMIT('messenger.remove', msg);
			break;

		// New answers in the threads the person follows
		case 'follows':
			common.followunread = msg.unread || 0;
			FUNC.menu();
			EMIT('messenger.follows');
			break;

		case 'typing':
			EMIT('messenger.typing', msg);
			break;

		case 'error':
			EMIT('messenger.error', msg);
			// A text from the server says what went wrong, a number is a generic error
			SETTER('notify/warning', typeof(msg.error) === 'string' ? Thelpers.encode(msg.error) : TEXTS.error);
			break;
	}
});

FUNC.directory = function(msg) {

	var first = !common.me;

	SET('common.me', msg.me);
	SET('common.users', msg.users);
	SET('common.channels', msg.channels);

	var theme = msg.me.theme || 'auto';
	var dark = theme === 'dark' || (theme === 'auto' && W.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
	$('body').tclass('ui-dark', dark);

	FUNC.menu();
	FUNC.nav();

	if (first) {
		$('body').rclass('invisible', 100);
	} else if (common.current) {
		// The open conversation may have been renamed or removed
		var item = common.current.kind === 'channel' ? common.channels.findItem('id', common.current.id) : FUNC.user(common.current.id);
		if (item) {
			common.current.item = item;
			UPD('common.current');
		} else
			REDIRECT('/');
	}

	EMIT('messenger.directory');
};

FUNC.isadmin = function() {
	return !!(common.me && common.me.issa);
};

FUNC.menu = function() {
	var menu = [];
	var keys = ['tasks', 'threads', 'favorites'];
	if (FUNC.isadmin())
		keys.push('users', 'channels', 'settings');
	keys.push('account');
	for (var key of keys) {
		var item = CLONE(TEXTS.menu[key]);
		item.id = key;
		item.active = common.page === key;
		if (key === 'threads')
			item.badge = common.followunread || 0;
		menu.push(item);
	}
	SET('common.menu', menu);
};

// The lists of the side bar
FUNC.nav = function() {

	var nav = { channels: [], users: [], admin: FUNC.isadmin() };
	var unread = 0;
	var drafts = FUNC.drafts();
	var now = new Date();
	var current = common.current;

	for (var channel of common.channels) {
		var thread = common.threads[channel.id] || EMPTYOBJECT;
		var item = { id: channel.id, name: channel.name, linker: channel.linker, unread: thread.isunsubscribed ? 0 : thread.unread, muted: thread.dtmute && new Date(thread.dtmute) > now, isunsubscribed: thread.isunsubscribed };
		item.active = current && current.kind === 'channel' && current.id === channel.id;
		item.draft = !item.active && !!drafts['channel' + channel.id];
		item.search = channel.name.toSearch();
		unread += item.unread || 0;
		nav.channels.push(item);
	}

	for (var user of common.users) {
		var thread = common.threads[user.id] || EMPTYOBJECT;
		var me = common.me && user.id === common.me.id;
		var active = current && current.kind === 'user' && current.id === user.id;
		var draft = !active && !!drafts['user' + user.id];
		if (!me && !thread.isrecent && !thread.unread && !active && !draft)
			continue;
		var item = { id: user.id, name: user.name, linker: user.linker, online: me || user.online, me: me, unread: thread.unread, muted: thread.dtmute && new Date(thread.dtmute) > now, dnd: user.dnd, status: user.status, statusemoji: user.statusemoji };
		item.active = active;
		item.draft = draft;
		item.search = user.name.toSearch();
		unread += item.unread || 0;
		nav.users.push(item);
	}

	// The person first, then the others by name
	nav.users.sort((a, b) => a.me ? -1 : b.me ? 1 : a.name.localeCompare(b.name));

	SET('common.nav', nav);
	SET('common.unread', unread);
	// The list is drawn again: the search of the side bar hides again what does not match
	SETTER('search/search');
	EMIT('messenger.nav');
};

// Enter in the search of the side bar finds the text in every conversation, Escape empties it
$(document).on('keydown', '.sidebarsearch input', function(e) {
	var q = (common.sidebarq || '').trim();
	if (e.key === 'Enter' && q.length > 1) {
		e.preventDefault();
		FUNC.findall();
	} else if (e.key === 'Escape' && q) {
		e.preventDefault();
		SET('common.sidebarq', '');
	}
});

FUNC.findall = function() {
	var q = (common.sidebarq || '').trim();
	SET('formsearch.q', q);
	SET('common.form', 'formsearch');
	EXEC('formsearch/search');
};

// Opens a conversation at one of its messages
// "answer" is an answer of the thread of the message "id"
FUNC.openmessage = function(conversation, id, answer) {
	var current = common.current;
	if (current && common.page === 'chat' && current.kind === conversation.kind && current.id === conversation.id) {
		EXEC('chat/gotomessage', id, answer);
		return;
	}
	common.pendinggoto = id;
	common.pendinganswer = answer || null;
	REDIRECT('/' + (conversation.kind === 'channel' ? 'channels' : 'users') + '/' + conversation.linker + '/');
};

// A new or edited message from the server
FUNC.incoming = function(message, edited) {

	message.dtcreated = message.dtcreated ? new Date(message.dtcreated) : new Date();
	EMIT('messenger.message', message, edited);

	if (edited || !common.me || message.userid === common.me.id)
		return;

	// An answer of a thread is only for the people who follow the thread
	if (message.parentid && (!message.followers || message.followers.indexOf(common.me.id) === -1))
		return;

	var kind = message.threadid.indexOf('_') === -1 ? 'channel' : 'user';
	var targetid = kind === 'channel' ? message.threadid : message.userid;
	var thread = common.threads[targetid] || EMPTYOBJECT;
	var reading = common.current && common.current.kind === kind && common.current.id === targetid && !document.hidden && (!message.parentid || common.openthread === message.parentid);

	// Do not disturb: the message is counted, but nothing sounds or pops up
	if (reading || thread.isunsubscribed || (thread.dtmute && new Date(thread.dtmute) > new Date()) || common.me.dnd)
		return;

	common.volume && SETTER('sounds/play', 'message');

	if (common.notifications && document.hidden) {
		var author = FUNC.user(message.userid);
		var channel = kind === 'channel' ? common.channels.findItem('id', targetid) : null;
		var title = channel ? TEXTS.newmessagein.format(channel.name) : TEXTS.newmessage.format(author ? author.name : '');
		var body = FUNC.shorten(FUNC.plaintext(message.body), 120) || TEXTS.file;
		SETTER('nativenotifications/show', title, body, function() {
			W.focus();
			REDIRECT(channel ? ('/channels/' + channel.linker + '/') : ('/users/' + author.linker + '/'));
		});
	}
};

// The server knows if the window is hidden: then the messages are counted as unread
document.addEventListener('visibilitychange', function() {
	FUNC.wssend({ type: 'visible', value: !document.hidden });
});

// ==================================
// Actions of the side bar
// ==================================

FUNC.togglesounds = function() {
	var value = common.volume ? 0 : 50;
	localStorage.setItem('messenger.sounds', value ? '1' : '0');
	SET('common.volume', value);
};

// ==================================
// Web Push: notifications when the app is closed
// ==================================

FUNC.canpush = function() {
	return !!(W.isSecureContext && navigator.serviceWorker && W.PushManager && W.Notification);
};

FUNC.pushsubscribe = function() {
	if (!FUNC.canpush() || Notification.permission !== 'granted')
		return;
	navigator.serviceWorker.register('/sw.js').then(function(registration) {
		return navigator.serviceWorker.ready.then(function() {
			return registration.pushManager.getSubscription().then(function(subscription) {
				if (subscription)
					return subscription;
				return new Promise(function(resolve, reject) {
					TAPI('Push|key', function(response) {
						if (!response || !response.key)
							return reject();
						var raw = atob(response.key.replace(/-/g, '+').replace(/_/g, '/'));
						var key = new Uint8Array(raw.length);
						for (var i = 0; i < raw.length; i++)
							key[i] = raw.charCodeAt(i);
						registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).then(resolve, reject);
					});
				});
			});
		}).then(function(subscription) {
			var json = subscription.toJSON();
			TAPI('Push|subscribe', { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth }, NOOP);
		});
	}).catch(NOOP);
};

FUNC.pushunsubscribe = function() {
	if (!FUNC.canpush())
		return;
	navigator.serviceWorker.getRegistration('/').then(function(registration) {
		return registration && registration.pushManager.getSubscription().then(function(subscription) {
			if (subscription) {
				TAPI('Push|unsubscribe', { endpoint: subscription.endpoint }, NOOP);
				return subscription.unsubscribe();
			}
		});
	}).catch(NOOP);
};

// A click on a notification of the service worker opens its conversation in this window
navigator.serviceWorker && navigator.serviceWorker.addEventListener('message', function(e) {
	if (e.data && e.data.type === 'open' && typeof(e.data.url) === 'string' && e.data.url.indexOf(location.origin + '/') === 0)
		REDIRECT(e.data.url.substring(location.origin.length));
});

// The subscription of this browser is renewed on every start (the push service may have changed it)
ON('messenger.ready', function() {
	common.notifications && FUNC.pushsubscribe();
});

FUNC.togglenotifications = function() {

	if (common.notifications) {
		localStorage.setItem('messenger.notifications', '0');
		SET('common.notifications', false);
		FUNC.pushunsubscribe();
		return;
	}

	if (!W.Notification) {
		SETTER('message/warning', TEXTS.notificationsblocked);
		return;
	}

	Notification.requestPermission().then(function(permission) {
		var is = permission === 'granted';
		localStorage.setItem('messenger.notifications', is ? '1' : '0');
		SET('common.notifications', is);
		!is && SETTER('message/warning', TEXTS.notificationsblocked);
		is && FUNC.pushsubscribe();
	});
};

FUNC.togglemenu = function() {
	$('body').tclass('showmenu');
};

// ==================================
// Do not disturb
// ==================================

FUNC.timezone = function() {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
	} catch (e) {
		return '';
	}
};

// "15:00", or "mañana 08:00" when it is another day
Thelpers.dndtime = function(value) {
	if (!value)
		return '';
	var date = new Date(value);
	var now = new Date();
	return (date.toDateString() === now.toDateString() ? '' : date.toDateString() === now.add('1 day').toDateString() ? (TEXTS.tomorrow + ' ') : (date.format('dd.MM.') + ' ')) + date.format('HH:mm');
};

FUNC.dndmenu = function(el) {

	var me = common.me;
	var items = [];
	var tomorrow = new Date().add('1 day');
	tomorrow.setHours(8, 0, 0, 0);
	var monday = new Date();
	monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7));
	monday.setHours(8, 0, 0, 0);

	items.push({ id: 30, name: TEXTS.dnd30, icon: 'ti ti-minus-circle' });
	items.push({ id: 60, name: TEXTS.dnd60, icon: 'ti ti-minus-circle' });
	items.push({ id: 120, name: TEXTS.dnd120, icon: 'ti ti-minus-circle' });
	items.push({ id: tomorrow, name: TEXTS.dndtomorrow, icon: 'ti ti-minus-circle' });
	items.push({ id: monday, name: TEXTS.dndmonday, icon: 'ti ti-minus-circle' });
	if (me.dnduntil && new Date(me.dnduntil) > new Date())
		items.push({ id: 0, name: TEXTS.dndoff, icon: 'ti ti-bell' });
	items.push({ id: 'schedule', name: TEXTS.dndschedule, icon: 'ti ti-clock' });

	var opt = {};
	opt.element = el;
	opt.align = 'left';
	opt.position = 'top';
	opt.items = items;
	opt.callback = function(item) {
		if (item.id === 'schedule') {
			REDIRECT('/account/#dnd');
			return;
		}
		var until = item.id instanceof Date ? item.id : item.id ? new Date().add(item.id + ' minutes') : null;
		TAPI('Account|dnd ERROR', { until: until, timezone: FUNC.timezone() }, NOOP);
	};
	SETTER('menu/show', opt);
};

FUNC.logout = function() {
	// This browser gets no more notifications of the person
	FUNC.pushunsubscribe();
	TAPI('Account|logout', function() {
		try {
			localStorage.removeItem(FUNC.draftkey());
		} catch (e) {}
		location.href = '/';
	});
};

FUNC.newconversation = function(el) {
	var opt = {};
	opt.element = el;
	opt.placeholder = TEXTS.find;
	opt.items = common.users.map(function(user) {
		return { id: user.id, name: user.name, linker: user.linker };
	});
	opt.callback = function(item) {
		REDIRECT('/users/' + item.linker + '/');
	};
	SETTER('directory/show', opt);
};

FUNC.hideconversation = function(el) {
	var id = el.attrd('id');
	FUNC.wssend({ type: 'hide', targetid: id });
	if (common.current && common.current.kind === 'user' && common.current.id === id)
		REDIRECT('/');
};

// A file dropped outside the conversation must not open in the browser (and leave the app)
$(document).on('dragover drop', function(e) {
	var dt = e.originalEvent.dataTransfer;
	if (dt && Array.prototype.indexOf.call(dt.types || [], 'Files') !== -1)
		e.preventDefault();
});

// ==================================
// Drafts: what the person was writing in each conversation, kept in this browser
// ==================================

FUNC.draftkey = function() {
	return 'messenger.drafts.' + (common.me ? common.me.id : '');
};

FUNC.drafts = function() {
	try {
		return JSON.parse(localStorage.getItem(FUNC.draftkey()) || '{}') || {};
	} catch (e) {
		return {};
	}
};

FUNC.draft = function(id, value) {
	var drafts = FUNC.drafts();
	if (value === undefined)
		return drafts[id] || null;
	var had = !!drafts[id];
	if (value)
		drafts[id] = value;
	else
		delete drafts[id];
	try {
		localStorage.setItem(FUNC.draftkey(), JSON.stringify(drafts));
	} catch (e) {}
	// The side bar shows the pencil only when a draft appears or goes
	had !== !!value && setTimeout2('draftnav', FUNC.nav, 100);
};

// ==================================
// Routing
// ==================================

FUNC.reloadpage = function() {
	$('body').rclass('showmenu');
	var plugin = PLUGINS[common.page];
	plugin && plugin.reload && plugin.reload();
};

FUNC.showpage = function(page, current) {
	// The unread messages of the conversation are kept before the server marks them as read (the chat may load later)
	var thread = current ? common.threads[current.id] : null;
	common.openedunread = thread && !thread.isunsubscribed ? (thread.unread || 0) : 0;
	common.current = current || null;
	SET('common.current', common.current);
	SET('common.page', page);
	EMIT('messenger.current', common.current);
	FUNC.menu();
	FUNC.nav();
	FUNC.wssend({ type: 'open', kind: current ? current.kind : null, targetid: current ? current.id : null, visible: !document.hidden });
	$('body').rclass('showmenu');
};

MIDDLEWARE('ready', function(next) {
	WAIT(() => common.me, next);
});

NAV.clientside('.jR');

ROUTE('/', () => FUNC.showpage('tasks'), 'ready');
ROUTE('/favorites/', () => FUNC.showpage('favorites'), 'ready');
ROUTE('/threads/', () => FUNC.showpage('threads'), 'ready');
ROUTE('/account/', () => FUNC.showpage('account'), 'ready');
ROUTE('/admin/people/', () => FUNC.showpage(FUNC.isadmin() ? 'users' : 'tasks'), 'ready');
ROUTE('/admin/channels/', () => FUNC.showpage(FUNC.isadmin() ? 'channels' : 'tasks'), 'ready');
ROUTE('/admin/settings/', () => FUNC.showpage(FUNC.isadmin() ? 'settings' : 'tasks'), 'ready');

ROUTE('/channels/{linker}/', function(linker) {
	var item = common.channels.findItem('linker', linker);
	if (item)
		FUNC.showpage('chat', { kind: 'channel', id: item.id, item: item });
	else
		REDIRECT('/');
}, 'ready');

ROUTE('/users/{linker}/', function(linker) {
	var item = common.users.findItem('linker', linker);
	if (item)
		FUNC.showpage('chat', { kind: 'user', id: item.id, item: item });
	else
		REDIRECT('/');
}, 'ready');

Thelpers.filesize = function(size) {
	return FUNC.filesize(size);
};

ON('@flag showloading', function() {
	SETTER('loading/show');
});

ON('@flag hideloading', function() {
	SETTER('loading/hide', 500);
});

ON('@flag saved', function() {
	SETTER('notify/success', TEXTS.saved);
});

ON('@flag copied', function() {
	SETTER('notify/success', TEXTS.copied);
});

// The image viewer and the forms come from the catalogue: their buttons with only an icon get a name
ON('component', function(com) {
	if (com.name !== 'imageviewer' && com.name !== 'miniform')
		return;
	setTimeout(function() {
		com.element.find('button[name]').each(function() {
			var label = TEXTS.iconbuttons[this.name];
			label && !this.getAttribute('aria-label') && this.setAttribute('aria-label', label);
		});
	}, 100);
});

// The loading screen of the start goes away with the first data of the app; without a connection after 10 seconds
FUNC.loaded = function() {
	if (!common.loaded) {
		common.loaded = true;
		SETTER('loading/hide', 300);
	}
};

setTimeout(FUNC.loaded, 10000);

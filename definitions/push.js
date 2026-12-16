// ==================================
// Web Push
// ==================================

// The browsers of the people get a notification of a message when Messenger is not open. The app has its own
// keys (VAPID, created once and kept with its settings) and every notification is encrypted for the browser
// (aes128gcm, RFC 8291): the push service of the browser cannot read it. Only the push services of the browsers
// are called.

var PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com|push\.services\.microsoft\.com)$/i;

function b64url(buffer) {
	return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(value) {
	return Buffer.from((value || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

// The keys of the app: the public one goes to the browsers, the private one signs every request
if (!MAIN.db.vapid) {
	var pair = Total.Crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	var jwk = pair.privateKey.export({ format: 'jwk' });
	MAIN.db.vapid = { jwk: jwk, key: b64url(Buffer.concat([Buffer.from([4]), unb64url(jwk.x), unb64url(jwk.y)])) };
	MAIN.db.save();
}

var VAPID_KEY = Total.Crypto.createPrivateKey({ key: MAIN.db.vapid.jwk, format: 'jwk' });

FUNC.pushkey = function() {
	return MAIN.db.vapid.key;
};

FUNC.ispushendpoint = function(endpoint) {
	try {
		var uri = new URL(endpoint);
		return uri.protocol === 'https:' && !uri.port && !uri.username && PUSH_HOSTS.test(uri.hostname);
	} catch (e) {
		return false;
	}
};

// The token that says to the push service which app sends (valid 12 hours)
function vapid(endpoint) {
	var uri = new URL(endpoint);
	var header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
	var payload = b64url(JSON.stringify({ aud: uri.origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONF.mail_from ? ('mailto:' + CONF.mail_from) : (CONF.url || 'https://www.totaljs.com') }));
	var signature = Total.Crypto.sign('sha256', Buffer.from(header + '.' + payload), { key: VAPID_KEY, dsaEncoding: 'ieee-p1363' });
	return 'vapid t={0}.{1}.{2}, k={3}'.format(header, payload, b64url(signature), MAIN.db.vapid.key);
}

// aes128gcm: one record with the key of this message in its header
function encrypt(subscription, text) {

	var uapublic = unb64url(subscription.p256dh);
	var authsecret = unb64url(subscription.auth);

	var ecdh = Total.Crypto.createECDH('prime256v1');
	var aspublic = ecdh.generateKeys();
	var secret = ecdh.computeSecret(uapublic);
	var salt = Total.Crypto.randomBytes(16);

	var info = Buffer.concat([Buffer.from('WebPush: info\0'), uapublic, aspublic]);
	var ikm = Buffer.from(Total.Crypto.hkdfSync('sha256', secret, authsecret, info, 32));
	var cek = Buffer.from(Total.Crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
	var nonce = Buffer.from(Total.Crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

	var cipher = Total.Crypto.createCipheriv('aes-128-gcm', cek, nonce);
	// 0x02: the last (and only) record
	var body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

	var header = Buffer.alloc(21);
	salt.copy(header, 0);
	header.writeUInt32BE(4096, 16);
	header.writeUInt8(aspublic.length, 20);

	return Buffer.concat([header, aspublic, body]);
}

// Sends one notification; a subscription that the browser has ended is removed
function send(subscription, data, urgency) {

	if (!FUNC.ispushendpoint(subscription.endpoint))
		return;

	var body;
	try {
		body = encrypt(subscription, JSON.stringify(data));
	} catch (e) {
		return;
	}

	var headers = {};
	headers.authorization = vapid(subscription.endpoint);
	headers['content-encoding'] = 'aes128gcm';
	headers['content-type'] = 'application/octet-stream';
	headers['content-length'] = body.length;
	headers.ttl = '86400';
	headers.urgency = urgency || 'normal';
	// One notification per conversation: a newer one replaces the older one in the push service
	if (data.tag)
		headers.topic = data.tag.replace(/[^a-z0-9_-]/gi, '').substring(0, 32);

	var req = Total.Https.request(subscription.endpoint, { method: 'POST', headers: headers, lookup: FUNC.safelookup, timeout: 10000 }, function(res) {
		res.resume();
		if (res.statusCode === 404 || res.statusCode === 410)
			DATA.remove('tbl_push').schema(CONF.schema).where('endpoint', subscription.endpoint).callback(NOOP);
	});
	req.on('timeout', () => req.destroy());
	req.on('error', NOOP);
	req.end(body);
}

// The people of a conversation who are not in Messenger now get a notification: a direct message always,
// a message of a channel when it mentions them. Nothing for muted, not followed or "do not disturb".
FUNC.push = async function(user, conversation, message, recipients, followers) {

	var targets = [];

	for (var userid of recipients) {

		if (userid === user.id || (MAIN.clients[userid] && MAIN.clients[userid].size))
			continue;

		var target = MAIN.users[userid];
		if (!target || target.isblocked || FUNC.isdnd(target))
			continue;

		var targetid = conversation.kind === 'channel' ? conversation.targetid : user.id;
		var thread = FUNC.thread(userid, targetid);
		if (thread.isunsubscribed || FUNC.ismuted(thread))
			continue;

		// The followers of a thread are already chosen
		if (!followers && conversation.kind === 'channel' && (message.body || '').indexOf('](' + userid + ')') === -1)
			continue;

		targets.push(target);
	}

	if (!targets.length)
		return;

	var subscriptions = await DATA.find('tbl_push').schema(CONF.schema).fields('userid,endpoint,p256dh,auth').in('userid', targets.map(n => n.id)).promise();
	if (!subscriptions.length)
		return;

	var text = (message.body || '').replace(/@\[((?:\\.|[^\]\\])*)\]\((?:\\.|[^)\\])*\)/g, '@$1').replace(/[*_~`>#]/g, '').replace(/\s+/g, ' ').trim();
	if (!text && message.files && message.files.length)
		text = message.files.map(n => n.name).join(', ');

	for (var target of targets) {

		var language = target.language || CONF.language || '';
		var data = {};
		data.tag = message.threadid;
		data.body = message.issecret ? TRANSLATE(language, '@(A secret message)') : text.max(160);

		if (conversation.kind === 'channel') {
			data.title = TRANSLATE(language, '@(New message in #{0})').format(conversation.channel.name);
			data.body = user.name + ': ' + data.body;
			data.url = '/channels/' + conversation.channel.linker + '/';
		} else {
			data.title = user.name;
			data.url = '/users/' + user.linker + '/';
		}

		for (var subscription of subscriptions) {
			if (subscription.userid === target.id)
				send(subscription, data, 'high');
		}
	}
};

NEWACTION('Push|key', {
	name: 'Public key for Web Push',
	route: '+API ?',
	user: true,
	action: function($) {
		$.callback({ key: FUNC.pushkey() });
	}
});

// A browser of the person: the same address is saved once (a person has 10 browsers at most)
NEWACTION('Push|subscribe', {
	name: 'Subscribe a browser to Web Push',
	route: '+API ?',
	input: '*endpoint:String, *p256dh:String, *auth:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);

		if (!user || !FUNC.ispushendpoint(model.endpoint) || model.endpoint.length > 1000 || !(/^[\w-]{80,100}$/).test(model.p256dh) || !(/^[\w-]{16,30}$/).test(model.auth)) {
			$.invalid(400);
			return;
		}

		await DATA.query('INSERT INTO "{0}"."tbl_push" (endpoint,userid,p256dh,auth,dtcreated) VALUES($1,$2,$3,$4,timezone(\'utc\'::text, now())) ON CONFLICT (endpoint) DO UPDATE SET userid=$2, p256dh=$3, auth=$4'.format(CONF.schema), [model.endpoint, user.id, model.p256dh, model.auth]).promise($);

		// The oldest browsers over 10 go away
		await DATA.query('DELETE FROM "{0}"."tbl_push" WHERE userid=$1 AND endpoint NOT IN (SELECT endpoint FROM "{0}"."tbl_push" WHERE userid=$1 ORDER BY dtcreated DESC LIMIT 10)'.format(CONF.schema), [user.id]).promise($);

		$.success();
	}
});

NEWACTION('Push|unsubscribe', {
	name: 'Unsubscribe a browser from Web Push',
	route: '+API ?',
	input: '*endpoint:String',
	user: true,
	action: async function($, model) {
		var user = FUNC.me($);
		await DATA.remove('tbl_push').schema(CONF.schema).where('endpoint', model.endpoint).where('userid', user.id).promise($);
		$.success();
	}
});

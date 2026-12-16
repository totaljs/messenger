exports.icon = 'ti ti-user';
exports.name = '@(My account)';
exports.position = 90;
exports.visible = () => true;
exports.divider = true;

exports.install = function() {
	ROUTE('-GET /*', login);
	ROUTE('FILE /photos/*.*', photo);
	ROUTE('+POST /api/photo/ @upload <2MB', upload);
};

function login($) {
	var model = {};
	model.firstadmin = MAIN.db.firstadmin;
	model.openplatform = CONF.op && CONF.openplatform ? CONF.openplatform : '';
	$.view('#account/login', model);
}

// Own sign in: the cookie holds the encrypted id of the person, bound to the browser
// The sessions and the sign in count their failures apart: a visit before signing in is not a failure
// (it was, and five visits blocked the sign in of a person who had not typed a password yet)
var BAN_SESSION = 'session_';
var BAN_LOGIN = 'login_';

FUNC.authadmin = function($) {

	var token = $.cookie(CONF.cookie);
	if (!token) {
		$.invalid();
		return;
	}

	// Only a cookie that is wrong counts (a forged one, or an old one of a removed person)
	if (BLOCKED(BAN_SESSION + $.ip, 10)) {
		$.invalid();
		return;
	}

	var session = DECRYPTREQ($, token, MAIN.db.secret);
	var user = session && session.expire > NOW ? MAIN.users[session.id] : null;

	if (user && !user.isblocked && !user.isop) {
		BLOCKED(BAN_SESSION + $.ip, -1);
		$.success(user);
	} else {
		// The browser stops sending a cookie that does not work
		$.cookie(CONF.cookie, '', '-1 day');
		$.invalid();
	}
};

FUNC.signin = function($, user) {
	var session = {};
	session.id = user.id;
	session.expire = NOW.add('1 month');
	$.cookie(CONF.cookie, ENCRYPTREQ($, session, MAIN.db.secret), session.expire);
	// The own account wins: an old cookie of the OpenPlatform would be checked first and the sign in would never hold
	$.cookie(CONF.op_cookie) && $.cookie(CONF.op_cookie, '', '-1 day');
	user.dtlogged = NOW;
	DATA.modify('tbl_user', { dtlogged: NOW }).schema(CONF.schema).id(user.id).callback(NOOP);
};

NEWACTION('Account|login', {
	name: 'Sign in',
	route: '-API ?',
	input: '*email:String, *password:String',
	action: function($, model) {

		if (BLOCKED(BAN_LOGIN + $.ip, 5, '15 minutes')) {
			$.invalid('@(Too many attempts, try it again later)');
			return;
		}

		var email = model.email.toLowerCase();
		var user = Object.values(MAIN.users).findItem(n => !n.isop && n.email && n.email.toLowerCase() === email);

		if (!user || !user.password || user.password !== FUNC.hashpassword(model.password, user.salt)) {
			$.invalid('@(Wrong e-mail or password)');
			return;
		}

		if (user.isblocked) {
			$.invalid('@(Your account is blocked)');
			return;
		}

		BLOCKED(BAN_LOGIN + $.ip, -1);
		BLOCKED(BAN_SESSION + $.ip, -1);
		FUNC.signin($, user);
		$.success();
	}
});

NEWACTION('Account|logout', {
	name: 'Sign out',
	route: '+API ?',
	user: true,
	action: function($) {
		$.cookie(CONF.cookie, '', '-1 day');
		$.cookie(CONF.op_cookie, '', '-1 day');
		$.success();
	}
});

NEWACTION('Account|read', {
	name: 'Read my account',
	route: '+API ?',
	user: true,
	action: function($) {

		var user = FUNC.me($);
		if (!user) {
			$.invalid(401);
			return;
		}

		var model = FUNC.publicme(user);
		model.language = user.language || '';
		model.password = '';
		model.firstadmin = !!(MAIN.db.firstadmin && MAIN.db.firstadmin.email === user.email);
		$.callback(model);
	}
});

var REG_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
var AVATARS = ['marble', 'beam', 'pixel', 'sunset', 'ring', 'bauhaus'];

// Pauses the notifications until a time (at most a week), or ends the pause
NEWACTION('Account|dnd', {
	name: 'Do not disturb until a time',
	route: '+API ?',
	input: 'until:Date, timezone:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		if (!user) {
			$.invalid(401);
			return;
		}

		var until = model.until && model.until > NOW ? model.until : null;
		if (until && until > NOW.add('7 days'))
			until = NOW.add('7 days');

		var data = { id: user.id, dnduntil: until };
		if (FUNC.istimezone(model.timezone))
			data.timezone = model.timezone;

		try {
			await FUNC.user_save(data);
		} catch (e) {
			FUNC.invalid($, e);
			return;
		}

		user.$dnd = FUNC.isdnd(user);
		$.success();
	}
});

NEWACTION('Account|save', {
	name: 'Save my account',
	route: '+API ?',
	input: '*name:String, email:Email, status:String, statusemoji:String, avatar:String, dndfrom:String, dndto:String, timezone:String, password:String, photo:String, theme:{auto|light|dark}, language:{|en|es}, isnotify:Boolean',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		if (!user) {
			$.invalid(401);
			return;
		}

		var data = {};
		data.id = user.id;
		data.status = (model.status || '').max(100);
		data.statusemoji = FUNC.isemoji(model.statusemoji) ? model.statusemoji : '';
		// A style of UserAvatar, or empty: chosen from the id
		data.avatar = AVATARS.includes(model.avatar) ? model.avatar : '';
		data.dndfrom = REG_TIME.test(model.dndfrom || '') ? model.dndfrom : '';
		data.dndto = REG_TIME.test(model.dndto || '') ? model.dndto : '';
		if (!data.dndfrom || !data.dndto)
			data.dndfrom = data.dndto = '';
		data.timezone = FUNC.istimezone(model.timezone) ? model.timezone : (user.timezone || '');
		data.theme = model.theme || 'auto';
		data.isnotify = model.isnotify;
		data.photo = model.photo && (/^\/photos\/[a-z0-9]+\.[a-z]+$/i).test(model.photo) ? model.photo : (model.photo === user.photo ? user.photo : '');

		// The name, the e-mail and the password of people of the OpenPlatform come from the OpenPlatform
		if (!user.isop) {

			if (!model.email) {
				$.invalid('email');
				return;
			}

			data.name = model.name.max(50);
			data.email = model.email;
			data.language = model.language || '';

			if (model.password) {
				if (model.password.length < 8) {
					$.invalid('@(The password must have at least 8 characters)');
					return;
				}
				data.password = model.password;
			}
		}

		try {
			await FUNC.user_save(data);
		} catch (e) {
			FUNC.invalid($, e);
			return;
		}

		// The default administrator has a new password, the sign in page does not show the old one anymore
		if (data.password && MAIN.db.firstadmin) {
			delete MAIN.db.firstadmin;
			MAIN.db.save();
		}

		if (data.password)
			FUNC.signin($, user);

		$.success();
	}
});

// Channels the person does not want to follow: they stay in the list but their messages are not counted as unread
NEWACTION('Account|unsubscribe', {
	name: 'Follow or stop following a channel',
	route: '+API ?',
	input: '*id:String, value:Boolean',
	user: true,
	action: function($, model) {
		var user = FUNC.me($);
		var conversation = FUNC.conversation(user, 'channel', model.id);
		if (!conversation) {
			$.invalid(404);
			return;
		}
		var thread = FUNC.thread(user.id, model.id);
		thread.isunsubscribed = model.value === true;
		if (thread.isunsubscribed)
			thread.unread = 0;
		FUNC.thread_save(thread);
		FUNC.realtime_send(user.id, { type: 'thread', thread: FUNC.publicthread(thread) });
		$.success();
	}
});

async function upload($) {

	var file = $.files[0];
	if (!file || !(/^image\/(png|jpeg|gif|webp)$/).test(file.type)) {
		$.invalid('@(Choose an image)');
		return;
	}

	var id = UID();
	var meta = await file.fs('photos', id);
	$.success('/photos/{0}.{1}'.format(id, meta.ext));
}

function photo($) {
	var name = $.split[1] || '';
	var id = name.substring(0, name.lastIndexOf('.'));
	if ((/^[a-z0-9]+$/i).test(id))
		$.filefs('photos', id);
	else
		$.invalid(404);
}

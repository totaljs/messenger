// Messenger keeps people, channels and the state of every conversation in memory (a team chat has a few hundred
// people at most) and writes every change to PostgreSQL. The messages are read from the database.
// The tables are created from database.sql by FUNC.reconfigure() (modules/openplatform.js).

var config = MAIN.db.config;

if (!config.name)
	config.name = 'Messenger';

if (!CONF.schema)
	CONF.schema = 'messenger';

// The key of the session cookie of the own sign in (the OpenPlatform uses its own cookie)
CONF.cookie = 'messenger';

// The secret for the session tokens is created once and kept with the settings of the app
if (!MAIN.db.secret) {
	MAIN.db.secret = GUID(40);
	MAIN.db.save();
}

MAIN.users = {};      // id → person
MAIN.channels = [];   // channels sorted by name
MAIN.threads = {};    // userid → { targetid → state }
MAIN.clients = {};    // userid → Set of WebSocket clients
MAIN.ready = false;

var USER_FIELDS = 'id,name,linker,email,password,salt,status,statusemoji,avatar,dndfrom,dndto,dnduntil,timezone,position,department,photo,theme,language,locale,notify,channels,isop,issa,isnotify,isblocked,dtlogged,dtnotified,dtcreated';
var MAX_BODY = 4000;

// ==================================
// Loading
// ==================================

ON('configure', async function() {

	if (!CONF.database || MAIN.ready)
		return;

	try {

		var users = await DATA.find('tbl_user').schema(CONF.schema).fields(USER_FIELDS).where('isremoved', false).promise();
		var channels = await DATA.find('tbl_channel').schema(CONF.schema).fields('id,name,linker,description,dtcreated').where('isremoved', false).promise();
		var threads = await DATA.find('tbl_thread').schema(CONF.schema).fields('userid,targetid,lastid,unread,isrecent,isunsubscribed,dtmute,dtread').promise();

		for (var user of users) {
			user.online = false;
			user.sa = user.issa;
			user.permissions = [];
			MAIN.users[user.id] = user;
		}

		channels.quicksort('name');
		MAIN.channels = channels;

		for (var thread of threads) {
			if (!MAIN.threads[thread.userid])
				MAIN.threads[thread.userid] = {};
			MAIN.threads[thread.userid][thread.targetid] = thread;
		}

		// The first start: a channel for everybody and an administrator with a password shown on the sign in page
		if (!channels.length)
			await FUNC.channel_save({ name: 'General', description: 'The channel of the whole team' });

		if (!users.length)
			await FUNC.firstadmin();

		MAIN.ready = true;

	} catch (e) {
		Total.error(e, 'Messenger: loading');
	}
});

FUNC.firstadmin = async function() {
	var password = U.random_text(10);
	var user = {};
	user.name = 'Admin';
	user.email = 'admin@messenger.local';
	user.password = password;
	user.position = 'Administrator';
	user.department = 'Management';
	user.issa = true;
	await FUNC.user_save(user);
	MAIN.db.firstadmin = { email: user.email, password: password };
	MAIN.db.save();
};

// ==================================
// People
// ==================================

FUNC.hashpassword = function(password, salt) {
	return password.sha256(salt + MAIN.db.secret);
};

// A unique part of the URL of a person or a channel, e.g. "/users/anna-novak/"
FUNC.linker = function(name, list, id) {
	var linker = (name || '').slug() || GUID(8).toLowerCase();
	var base = linker;
	var index = 1;
	while (list.findItem(n => n.linker === linker && n.id !== id))
		linker = base + '-' + (++index);
	return linker;
};

// The person who sends the request (the OpenPlatform session or the own account)
FUNC.me = function($) {
	return $.user ? MAIN.users[$.user.id] : null;
};

FUNC.isadmin = function($) {
	var user = $.user;
	return user ? !!(user.sa || user.issa || (user.permissions && user.permissions.includes('admin'))) : false;
};

// The data of a person that other people can see
FUNC.publicuser = function(user) {
	var obj = {};
	obj.id = user.id;
	obj.name = user.name;
	obj.linker = user.linker;
	obj.status = user.status;
	obj.statusemoji = user.statusemoji || '';
	obj.dnd = FUNC.isdnd(user);
	obj.position = user.position;
	obj.department = user.department;
	obj.photo = user.photo;
	obj.avatar = user.avatar || '';
	obj.online = user.online;
	obj.isblocked = user.isblocked;
	obj.dtlogged = user.dtlogged;
	return obj;
};

FUNC.user_save = async function(model) {

	var users = Object.values(MAIN.users);
	var user = model.id ? MAIN.users[model.id] : null;
	var isnew = !user;

	if (model.email) {
		var email = model.email.toLowerCase();
		if (users.findItem(n => !n.isop && n.id !== model.id && n.email && n.email.toLowerCase() === email))
			throw '@(This e-mail address is already used)';
	}

	if (isnew) {
		user = {};
		user.id = model.id || UID();
		user.salt = GUID(10);
		user.online = false;
		user.dtcreated = NOW;
	}

	var data = {};

	for (var key of ['name', 'email', 'status', 'statusemoji', 'avatar', 'dndfrom', 'dndto', 'dnduntil', 'timezone', 'position', 'department', 'photo', 'theme', 'language', 'notify', 'channels', 'isop', 'issa', 'isnotify', 'isblocked']) {
		if (model[key] !== undefined)
			user[key] = data[key] = model[key];
	}

	// "sa" and "permissions" are read by the framework and by the module of the OpenPlatform
	user.sa = !!user.issa;
	user.permissions = EMPTYARRAY;

	if (data.channels)
		data.channels = user.channels = data.channels.length ? data.channels : null;

	if (model.name)
		user.linker = data.linker = FUNC.linker(model.name, users, user.id);

	if (model.password) {
		if (!user.salt)
			user.salt = GUID(10);
		data.salt = user.salt;
		user.password = data.password = FUNC.hashpassword(model.password, user.salt);
	}

	if (isnew) {
		data.id = user.id;
		data.salt = user.salt;
		data.dtcreated = NOW;
		await DATA.insert('tbl_user', data).schema(CONF.schema).promise();
		MAIN.users[user.id] = user;
	} else {
		data.dtupdated = NOW;
		await DATA.modify('tbl_user', data).schema(CONF.schema).id(user.id).promise();
	}

	FUNC.refresh();
	return user;
};

FUNC.user_remove = async function(id) {

	var user = MAIN.users[id];
	if (!user)
		return false;

	await DATA.modify('tbl_user', { isremoved: true, dtupdated: NOW }).schema(CONF.schema).id(id).promise();
	delete MAIN.users[id];

	var clients = MAIN.clients[id];
	if (clients) {
		for (var client of clients)
			client.close(4001, 'removed');
	}

	FUNC.refresh();
	return true;
};

// People of the OpenPlatform become people of Messenger when they open the app
OpenPlatform.oncreate = function(session) {

	var user = MAIN.users[session.id];
	var model = {};

	model.id = session.id;
	model.name = session.name;
	model.email = session.email;
	model.language = session.language || '';
	model.notify = session.notify || null;
	model.isop = true;

	if (session.photo)
		model.photo = session.photo;

	if (!user) {
		model.position = session.position || '';
		model.department = session.department || (session.groups && session.groups[0]) || '';
		model.issa = !!session.sa;
	}

	FUNC.user_save(model).catch(ERROR('Messenger: OpenPlatform user'));
};

// ==================================
// Channels
// ==================================

// Can the person read and write in the channel? "channels" empty = every channel
FUNC.canchannel = function(user, channel) {
	return !user.channels || !user.channels.length || user.channels.includes(channel.id);
};

FUNC.channel_save = async function(model) {

	var channel = model.id ? MAIN.channels.findItem('id', model.id) : null;

	if (model.id && !channel)
		throw 404;

	var data = {};
	data.name = model.name;
	data.description = model.description || '';
	data.linker = FUNC.linker(model.name, MAIN.channels, model.id);

	if (channel) {
		data.dtupdated = NOW;
		await DATA.modify('tbl_channel', data).schema(CONF.schema).id(channel.id).promise();
		channel.name = data.name;
		channel.description = data.description;
		channel.linker = data.linker;
	} else {
		data.id = UID();
		data.dtcreated = NOW;
		await DATA.insert('tbl_channel', data).schema(CONF.schema).promise();
		channel = data;
		MAIN.channels.push(channel);
	}

	MAIN.channels.quicksort('name');
	FUNC.refresh();
	return channel;
};

FUNC.channel_remove = async function(id) {
	var channel = MAIN.channels.findItem('id', id);
	if (!channel)
		return false;
	await DATA.modify('tbl_channel', { isremoved: true, dtupdated: NOW }).schema(CONF.schema).id(id).promise();
	MAIN.channels = MAIN.channels.remove('id', id);
	FUNC.refresh();
	return true;
};

// ==================================
// Conversations
// ==================================

// The id of a direct conversation: both ids sorted and joined
FUNC.pair = function(a, b) {
	return a < b ? (a + '_' + b) : (b + '_' + a);
};

// Resolves a conversation for a person: { kind, targetid, threadid, channel, target } or null when it is not allowed
FUNC.conversation = function(user, kind, targetid) {

	if (!user || !targetid)
		return null;

	if (kind === 'channel') {
		var channel = MAIN.channels.findItem('id', targetid);
		if (!channel || !FUNC.canchannel(user, channel))
			return null;
		return { kind: kind, targetid: targetid, threadid: targetid, channel: channel };
	}

	if (kind === 'user') {
		var target = MAIN.users[targetid];
		if (!target)
			return null;
		return { kind: kind, targetid: targetid, threadid: FUNC.pair(user.id, targetid), target: target };
	}

	return null;
};

// Resolves a thread id of a message for a person (who must be part of it)
FUNC.conversationbythread = function(user, threadid) {
	var index = threadid.indexOf('_');
	if (index === -1)
		return FUNC.conversation(user, 'channel', threadid);
	var a = threadid.substring(0, index);
	var b = threadid.substring(index + 1);
	if (a === user.id)
		return FUNC.conversation(user, 'user', b);
	if (b === user.id)
		return FUNC.conversation(user, 'user', a);
	return null;
};

FUNC.thread = function(userid, targetid) {
	var threads = MAIN.threads[userid];
	if (!threads)
		threads = MAIN.threads[userid] = {};
	var thread = threads[targetid];
	if (!thread)
		thread = threads[targetid] = { userid: userid, targetid: targetid, lastid: null, unread: 0, isrecent: false, isunsubscribed: false, dtmute: null, dtread: null };
	return thread;
};

// Writes the state of a thread (grouped: many changes in a second are one write)
FUNC.thread_save = function(thread) {
	setTimeout2('thread_' + thread.userid + '_' + thread.targetid, function() {
		var sql = 'INSERT INTO "{0}"."tbl_thread" (userid,targetid,lastid,unread,isrecent,isunsubscribed,dtmute,dtread,dtupdated) VALUES($1,$2,$3,$4,$5,$6,$7,$8,timezone(\'utc\'::text, now())) ON CONFLICT (userid,targetid) DO UPDATE SET lastid=$3, unread=$4, isrecent=$5, isunsubscribed=$6, dtmute=$7, dtread=$8, dtupdated=timezone(\'utc\'::text, now());'.format(CONF.schema);
		DATA.query(sql, [thread.userid, thread.targetid, thread.lastid, thread.unread, thread.isrecent, thread.isunsubscribed, thread.dtmute, thread.dtread]).callback(ERROR('Messenger: thread'));
	}, 1000);
};

FUNC.ismuted = function(thread) {
	return !!(thread.dtmute && thread.dtmute > NOW);
};

// ==================================
// Real time
// ==================================

FUNC.realtime_bind = function(client) {
	var userid = client.user.id;
	var set = MAIN.clients[userid];
	if (!set)
		set = MAIN.clients[userid] = new Set();
	set.add(client);
	return set.size === 1;
};

FUNC.realtime_unbind = function(client) {
	var userid = client.user.id;
	var set = MAIN.clients[userid];
	if (set) {
		set.delete(client);
		if (!set.size) {
			delete MAIN.clients[userid];
			return true;
		}
	}
	return false;
};

FUNC.realtime_send = function(userid, msg) {
	var set = MAIN.clients[userid];
	if (set) {
		for (var client of set)
			client.send(msg);
	}
};

FUNC.realtime_all = function(msg) {
	for (var userid in MAIN.clients)
		FUNC.realtime_send(userid, msg);
};

// The people and channels a person can see
FUNC.directory = function(user) {
	var output = {};
	output.users = [];
	output.channels = [];
	for (var id in MAIN.users)
		output.users.push(FUNC.publicuser(MAIN.users[id]));
	output.users.quicksort('name');
	for (var channel of MAIN.channels) {
		if (FUNC.canchannel(user, channel))
			output.channels.push({ id: channel.id, name: channel.name, linker: channel.linker, description: channel.description });
	}
	return output;
};

// Sends the new lists of people and channels to everybody (after a change by an administrator)
// "Do not disturb": paused until a time, or every day between two hours of the time zone of the person
FUNC.isdnd = function(user, now) {

	now = now || new Date();

	if (user.dnduntil && user.dnduntil > now)
		return true;

	if (!user.dndfrom || !user.dndto || user.dndfrom === user.dndto)
		return false;

	var time;
	try {
		time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: user.timezone || 'UTC' }).format(now);
	} catch (e) {
		time = now.toISOString().substring(11, 16);
	}

	// Over midnight (22:00 to 08:00) or in one day (13:00 to 15:00)
	return user.dndfrom < user.dndto ? (time >= user.dndfrom && time < user.dndto) : (time >= user.dndfrom || time < user.dndto);
};

// Every minute: the people whose "do not disturb" starts or ends are sent again to everybody
ON('service', function() {
	var changed = false;
	var now = new Date();
	for (var id in MAIN.users) {
		var user = MAIN.users[id];
		var dnd = FUNC.isdnd(user, now);
		if (user.$dnd !== undefined && user.$dnd !== dnd)
			changed = true;
		user.$dnd = dnd;
	}
	changed && FUNC.refresh();
});

FUNC.refresh = function() {
	setTimeout2('messenger_refresh', function() {
		for (var userid in MAIN.clients) {
			var user = MAIN.users[userid];
			if (user) {
				var msg = FUNC.directory(user);
				msg.type = 'directory';
				msg.me = FUNC.publicme(user);
				FUNC.realtime_send(userid, msg);
			}
		}
	}, 300);
};

// The data of the signed in person for the interface
FUNC.publicme = function(user) {
	var obj = FUNC.publicuser(user);
	obj.email = user.email;
	obj.theme = user.theme || 'auto';
	obj.isnotify = user.isnotify;
	obj.isop = user.isop;
	obj.issa = user.issa;
	obj.channels = user.channels;
	obj.dndfrom = user.dndfrom || '';
	obj.dndto = user.dndto || '';
	obj.dnduntil = user.dnduntil && user.dnduntil > NOW ? user.dnduntil : null;
	return obj;
};

// ==================================
// Messages
// ==================================

// Sends a message as a person (from the WebSocket, the API or code of an extension):
// opt.kind = 'channel' or 'user', opt.targetid, opt.body (Markdown), opt.files (optional),
// opt.id (optional, edits an own message), opt.secret (expires after a day), opt.robot, opt.mobile
FUNC.send = async function(user, opt) {

	if (!user || user.isblocked)
		throw 401;

	var conversation = FUNC.conversation(user, opt.kind, opt.targetid);
	if (!conversation)
		throw 404;

	var body = typeof(opt.body) === 'string' ? opt.body.trim() : '';
	if (body.length > MAX_BODY)
		body = body.substring(0, MAX_BODY);

	var files = FUNC.cleanfiles(opt.files);

	if (!body && !files)
		throw '@(The message is empty)';

	var message;
	var reply = null;
	var parent = null;
	var search = (body + ' ' + (files ? files.map(n => n.name).join(' ') : '')).toSearch();

	// A reply: the message it answers must be in the same conversation
	if (!opt.id && opt.reply && typeof(opt.reply) === 'string') {
		reply = await DATA.read('tbl_message').schema(CONF.schema).fields('id,userid,body,files').id(opt.reply).where('threadid', conversation.threadid).promise();
		reply = reply ? FUNC.replyinfo(reply) : null;
	}

	// An answer in the thread of a message of the same conversation (a thread has no threads, nothing secret)
	if (!opt.id && opt.parentid && typeof(opt.parentid) === 'string') {
		parent = await DATA.read('tbl_message').schema(CONF.schema).fields('id,userid,parentid,issecret').id(opt.parentid).where('threadid', conversation.threadid).promise();
		if (!parent || parent.parentid || parent.issecret)
			throw 404;
		opt.secret = false;
	}

	if (opt.id) {

		// Editing of an own message
		message = await DATA.read('tbl_message').schema(CONF.schema).id(opt.id).where('userid', user.id).where('threadid', conversation.threadid).promise();
		if (!message)
			throw 404;

		var data = { body: body, search: search, isedited: true, dtupdated: NOW };
		await DATA.modify('tbl_message', data).schema(CONF.schema).id(message.id).promise();
		message.body = body;
		message.isedited = true;
		message.dtupdated = data.dtupdated;

	} else {

		message = {};
		message.id = UID();
		message.threadid = conversation.threadid;
		message.userid = user.id;
		message.body = body;
		message.files = files;
		message.search = search;
		message.isrobot = !!opt.robot;
		message.ismobile = !!opt.mobile;
		message.issecret = !!opt.secret;
		message.replyid = reply ? reply.id : null;
		message.parentid = parent ? parent.id : null;
		message.dtexpire = opt.secret ? NOW.add('1 day') : null;
		message.dtcreated = new Date(); // the exact time keeps the order of fast messages

		var row = CLONE(message);
		row.files = files ? JSON.stringify(files) : null;
		await DATA.insert('tbl_message', row).schema(CONF.schema).promise();
	}

	delete message.search;

	if (reply)
		message.reply = reply;

	var recipients = FUNC.recipients(user, conversation);
	var followers = null;

	// The people who follow a thread: the author of the message, who answered and who is mentioned
	if (parent || message.parentid) {
		var parentid = parent ? parent.id : message.parentid;
		var answered = await DATA.query('SELECT DISTINCT userid FROM "{0}"."tbl_message" WHERE parentid=$1 UNION SELECT userid FROM "{0}"."tbl_message" WHERE id=$1'.format(CONF.schema), [parentid]).promise();
		followers = answered.map(n => n.userid);
		for (var userid of recipients) {
			if (followers.indexOf(userid) === -1 && body.indexOf('](' + userid + ')') !== -1)
				followers.push(userid);
		}
		message.followers = followers;
	}

	var msg = { type: 'message', message: message, edited: !!opt.id };

	for (var userid of recipients)
		FUNC.realtime_send(userid, msg);

	if (parent) {
		// The count of answers under the message, for everybody of the conversation
		var counted = await DATA.query('UPDATE "{0}"."tbl_message" SET replies=COALESCE(replies,0)+1, dtreplied=$2 WHERE id=$1 RETURNING replies'.format(CONF.schema), [parent.id, message.dtcreated]).promise();
		var info = { type: 'replies', threadid: conversation.threadid, messageid: parent.id, replies: counted.length ? counted[0].replies : 1, dtreplied: message.dtcreated, userid: user.id };
		for (var userid of recipients)
			FUNC.realtime_send(userid, info);
		// Answers in a thread are not unread messages of the conversation: only its followers hear of them
		var following = recipients.filter(n => followers.indexOf(n) !== -1);
		FUNC.follow(user.id, parent.id, conversation.threadid, following, message.dtcreated).catch(ERROR('Messenger: follow'));
		FUNC.push(user, conversation, message, following, true).catch(ERROR('Messenger: push'));
	} else if (!opt.id) {
		FUNC.unread(user, conversation, message, recipients);
		FUNC.push(user, conversation, message, recipients).catch(ERROR('Messenger: push'));
	}
	EMIT('messenger.message', message, user, conversation);

	// The preview of the first link comes a moment later (secret messages have none: the site would learn of them)
	var link = message.issecret ? '' : FUNC.firstlink(body);
	var oldlink = opt.id && message.preview ? message.preview.link : '';
	if (link !== oldlink && (link || message.preview)) {
		var setpreview = function(preview) {
			if (preview)
				preview = { link: link, url: preview.url, title: preview.title, description: preview.description, site: preview.site, image: preview.image };
			DATA.modify('tbl_message', { preview: preview ? JSON.stringify(preview) : null }).schema(CONF.schema).id(message.id).callback(ERROR('Messenger: preview'));
			var update = { type: 'preview', threadid: message.threadid, messageid: message.id, preview: preview || null };
			for (var userid of recipients)
				FUNC.realtime_send(userid, update);
		};
		if (link)
			FUNC.linkpreview(link, FUNC.language(user) || 'en', setpreview);
		else
			setpreview(null);
	}

	return message;
};

// Who receives the messages of a conversation
FUNC.recipients = function(user, conversation) {

	if (conversation.kind === 'user')
		return user.id === conversation.targetid ? [user.id] : [user.id, conversation.targetid];

	var output = [];
	for (var id in MAIN.users) {
		var item = MAIN.users[id];
		if (FUNC.canchannel(item, conversation.channel))
			output.push(id);
	}
	return output;
};

// Is one of the windows of the person showing the conversation?
FUNC.isreading = function(userid, targetid) {
	var set = MAIN.clients[userid];
	if (set) {
		for (var client of set) {
			if (client.targetid === targetid && client.visible !== false)
				return true;
		}
	}
	return false;
};

// Counts the new message as unread for everybody who does not read the conversation now
FUNC.unread = function(user, conversation, message, recipients) {

	for (var userid of recipients) {

		// The target of the conversation from the point of view of the recipient
		var targetid = conversation.kind === 'channel' ? conversation.targetid : (userid === user.id ? conversation.targetid : user.id);
		var thread = FUNC.thread(userid, targetid);

		if (conversation.kind === 'user')
			thread.isrecent = true;

		if (userid === user.id || FUNC.isreading(userid, targetid)) {
			thread.lastid = message.id;
			userid !== user.id && FUNC.markread(MAIN.users[userid], FUNC.conversation(MAIN.users[userid], conversation.kind, targetid));
		} else if (!thread.isunsubscribed && !FUNC.ismuted(thread)) {
			thread.unread++;
			if (conversation.kind === 'user' && !MAIN.clients[userid])
				FUNC.opnotify(MAIN.users[userid], user, message);
		}

		FUNC.realtime_send(userid, { type: 'thread', thread: FUNC.publicthread(thread) });
		FUNC.thread_save(thread);
	}
};

// The person has seen the conversation until now: the others get it a moment later (many reads in a row are one message)
FUNC.markread = function(user, conversation) {

	if (!user || !conversation)
		return;

	var thread = FUNC.thread(user.id, conversation.targetid);
	thread.dtread = new Date();
	FUNC.thread_save(thread);

	setTimeout2('read_' + user.id + '_' + conversation.threadid, function() {
		var msg = { type: 'read', threadid: conversation.threadid, userid: user.id, dtread: thread.dtread };
		for (var userid of FUNC.recipients(user, conversation)) {
			if (userid !== user.id)
				FUNC.realtime_send(userid, msg);
		}
	}, 1500);
};

// Until when the other people of a conversation have read it: [{ userid, dtread }]
FUNC.reads = function(user, conversation) {
	var output = [];
	for (var userid of FUNC.recipients(user, conversation)) {
		if (userid === user.id)
			continue;
		var threads = MAIN.threads[userid];
		var thread = threads ? threads[conversation.kind === 'channel' ? conversation.targetid : user.id] : null;
		thread && thread.dtread && output.push({ userid: userid, dtread: thread.dtread });
	}
	return output;
};

// What a reply shows of the message it answers
FUNC.replyinfo = function(message) {
	var file = message.files && message.files.length ? message.files[0].name : '';
	return { id: message.id, userid: message.userid, body: (message.body || '').max(160), file: file };
};

// The reactions of messages: messageid → [{ emoji, users }] in the order they were added
FUNC.reactions = async function(ids) {
	var output = {};
	if (!ids.length)
		return output;
	var response = await DATA.find('tbl_reaction').schema(CONF.schema).fields('messageid,userid,emoji').in('messageid', ids).sort('dtcreated').promise();
	for (var item of response) {
		var list = output[item.messageid] || (output[item.messageid] = []);
		var reaction = list.findItem('emoji', item.emoji);
		if (!reaction)
			list.push(reaction = { emoji: item.emoji, users: [] });
		reaction.users.push(item.userid);
	}
	return output;
};

// One emoji, some joined with zero width joiners or variation selectors: never text or markup
var REG_EMOJI = /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f|\p{Emoji_Modifier})+$/u;
var REG_PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

FUNC.isemoji = function(value) {
	return typeof(value) === 'string' && value.length <= 16 && REG_EMOJI.test(value) && REG_PICTURE.test(value);
};

FUNC.istimezone = function(value) {
	if (typeof(value) !== 'string' || !value || value.length > 60)
		return false;
	try {
		new Intl.DateTimeFormat('en', { timeZone: value });
		return true;
	} catch (e) {
		return false;
	}
};

// Adds or takes away a reaction of a person and sends the reactions of the message to the conversation
FUNC.react = async function(user, messageid, emoji) {

	if (!user || user.isblocked)
		throw 401;

	if (typeof(messageid) !== 'string' || !FUNC.isemoji(emoji))
		throw 400;

	var message = await DATA.read('tbl_message').schema(CONF.schema).fields('id,threadid').id(messageid).promise();
	var conversation = message ? FUNC.conversationbythread(user, message.threadid) : null;
	if (!conversation)
		throw 404;

	var mine = await DATA.find('tbl_reaction').schema(CONF.schema).fields('emoji').where('messageid', message.id).where('userid', user.id).promise();

	if (mine.findItem('emoji', emoji))
		await DATA.remove('tbl_reaction').schema(CONF.schema).where('messageid', message.id).where('userid', user.id).where('emoji', emoji).promise();
	else {
		// A person adds a few different emoji to a message at most
		if (mine.length >= 10)
			throw 400;
		await DATA.insert('tbl_reaction', { messageid: message.id, userid: user.id, emoji: emoji }).schema(CONF.schema).promise();
	}

	var reactions = (await FUNC.reactions([message.id]))[message.id] || [];
	var msg = { type: 'reaction', threadid: message.threadid, messageid: message.id, reactions: reactions };
	for (var userid of FUNC.recipients(user, conversation))
		FUNC.realtime_send(userid, msg);
};

// Removes a message: the author or an administrator. A message with a thread goes with its answers.
// The favorites stay: they are copies the people keep.
FUNC.remove = async function(user, messageid) {

	if (!user || user.isblocked)
		throw 401;

	if (typeof(messageid) !== 'string')
		throw 400;

	var message = await DATA.read('tbl_message').schema(CONF.schema).fields('id,threadid,userid,parentid,ispinned').id(messageid).promise();
	var conversation = message ? FUNC.conversationbythread(user, message.threadid) : null;
	if (!conversation)
		throw 404;

	if (message.userid !== user.id && !user.issa)
		throw 401;

	var removed = await DATA.query('DELETE FROM "{0}"."tbl_message" WHERE id=$1 OR parentid=$1 RETURNING id'.format(CONF.schema), [message.id]).promise();
	var ids = removed.map(n => n.id);

	if (ids.length)
		await DATA.query('DELETE FROM "{0}"."tbl_reaction" WHERE messageid=ANY($1)'.format(CONF.schema), [ids]).promise();

	var recipients = FUNC.recipients(user, conversation);
	var msg = { type: 'remove', threadid: message.threadid, messageid: message.id, parentid: message.parentid || null, ids: ids, ispinned: !!message.ispinned };
	for (var userid of recipients)
		FUNC.realtime_send(userid, msg);

	if (message.parentid) {
		// One answer less, the last one may be older now
		var counted = await DATA.query('UPDATE "{0}"."tbl_message" SET replies=GREATEST(COALESCE(replies,0)-1,0), dtreplied=(SELECT MAX(dtcreated) FROM "{0}"."tbl_message" WHERE parentid=$1) WHERE id=$1 RETURNING replies, dtreplied'.format(CONF.schema), [message.parentid]).promise();
		if (counted.length) {
			var info = { type: 'replies', threadid: message.threadid, messageid: message.parentid, replies: counted[0].replies, dtreplied: counted[0].dtreplied, userid: user.id };
			for (var userid of recipients)
				FUNC.realtime_send(userid, info);
		}
	} else
		await FUNC.unfollow(message.id);

	EMIT('messenger.remove', message, user, conversation);
};

// Pins or unpins a message for everybody in the conversation (50 pinned messages at most)
FUNC.pin = async function(user, messageid) {

	if (!user || user.isblocked)
		throw 401;

	if (typeof(messageid) !== 'string')
		throw 400;

	var message = await DATA.read('tbl_message').schema(CONF.schema).fields('id,threadid,ispinned,issecret,parentid').id(messageid).promise();
	var conversation = message ? FUNC.conversationbythread(user, message.threadid) : null;
	if (!conversation)
		throw 404;

	// A secret message goes away in a day: it is not pinned
	if ((message.issecret || message.parentid) && !message.ispinned)
		throw 400;

	var pinned = !message.ispinned;
	if (pinned) {
		var count = await DATA.count('tbl_message').schema(CONF.schema).where('threadid', message.threadid).where('ispinned', true).promise();
		if ((count && count.count != null ? +count.count : +count) >= 50)
			throw '@(A conversation has 50 pinned messages at most.)';
	}

	await DATA.modify('tbl_message', { ispinned: pinned, pinnedby: pinned ? user.id : null, dtpinned: pinned ? NOW : null }).schema(CONF.schema).id(message.id).promise();

	var msg = { type: 'pin', threadid: message.threadid, messageid: message.id, ispinned: pinned, userid: user.id };
	for (var userid of FUNC.recipients(user, conversation))
		FUNC.realtime_send(userid, msg);
};

FUNC.publicthread = function(thread) {
	return { targetid: thread.targetid, lastid: thread.lastid, unread: thread.unread, isrecent: thread.isrecent, isunsubscribed: thread.isunsubscribed, dtmute: FUNC.ismuted(thread) ? thread.dtmute : null };
};

// The languages of the app (resources/*.resource and the default English)
var LANGUAGES = ['en', 'es'];

// The language of the mails, the pushes and the notifications: the chosen one, else the one of the browser of the person
FUNC.language = function(user) {
	return (user && (user.language || user.locale)) || CONF.language || '';
};

// The browser of the person says its language: kept for the messages sent without a browser (mails, pushes)
FUNC.locale = function(user, headers) {
	var locale = (headers['accept-language'] || '').substring(0, 2).toLowerCase();
	if (LANGUAGES.includes(locale) && user.locale !== locale) {
		user.locale = locale;
		DATA.modify('tbl_user', { locale: locale }).schema(CONF.schema).id(user.id).callback(NOOP);
	}
};

// A person of the OpenPlatform who is not online gets a notification of a direct message
FUNC.opnotify = function(target, user, message) {

	if (!target || !target.notify || !CONF.op_reqtoken || !CONF.op_restoken || FUNC.isdnd(target))
		return;

	var model = {};
	// Plain text: the mentions by their names, without the marks of Markdown
	var text = (message.body || '').replace(/@\[((?:\\.|[^\]\\])*)\]\((?:\\.|[^)\\])*\)/g, '@$1').replace(/[*_~`>#]/g, '').replace(/\s+/g, ' ').trim();
	model.body = TRANSLATE(FUNC.language(target), '@(New message from {0}: {1})').format(user.name, text.max(100));
	model.path = '/users/' + user.linker + '/';
	model.icon = CONF.icon;
	model.color = CONF.color;

	var sign = target.notify.md5(CONF.op_reqtoken).md5(CONF.op_restoken);
	RESTBuilder.POST(target.notify, model).header('x-token', sign).callback(NOOP);
};

// Only files uploaded to Messenger can be attached
FUNC.cleanfiles = function(files) {

	if (!(files instanceof Array) || !files.length)
		return null;

	var output = [];

	for (var file of files) {
		if (!file || typeof(file.url) !== 'string' || !(/^\/download\/[a-z0-9-]+\.[a-z0-9]+$/i).test(file.url))
			continue;
		var item = {};
		item.name = (file.name + '').max(150);
		item.url = file.url;
		item.size = +file.size || 0;
		item.type = (file.type + '').max(100);
		if (file.width)
			item.width = +file.width || 0;
		if (file.height)
			item.height = +file.height || 0;
		output.push(item);
		if (output.length === 10)
			break;
	}

	return output.length ? output : null;
};

// The functions above throw a text or a status code when the data are wrong: an action answers it with $.invalid()
FUNC.invalid = function($, e) {
	if (typeof(e) === 'string' || typeof(e) === 'number')
		$.invalid(e);
	else {
		Total.error(e, $.id);
		$.invalid(500);
	}
};

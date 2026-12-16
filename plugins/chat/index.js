exports.icon = 'ti ti-comments';
exports.name = '@(Chat)';
exports.position = 1;
exports.visible = () => true;
exports.hidden = true;
exports.import = 'forms.html';

var SAFE_INLINE = { png: 1, jpg: 1, jpeg: 1, gif: 1, webp: 1 };
var PAGE = 30;

exports.install = function() {
	ROUTE('+SOCKET /api/socket/ <512KB', socket);
	ROUTE('+POST /api/upload/ @upload <20MB', upload);
	ROUTE('FILE /download/*.*', download);
};

// ==================================
// WebSocket
// ==================================

function socket($) {

	$.autodestroy(NOOP);

	$.on('open', function(client) {

		var user = MAIN.users[client.user.id];
		if (!user || user.isblocked) {
			client.close(4001, 'unauthorized');
			return;
		}

		client.mobile = (/mobile|android|iphone|ipad/i).test(client.headers['user-agent'] || '');

		var msg = FUNC.directory(user);
		msg.type = 'init';
		msg.me = FUNC.publicme(user);
		msg.threads = [];

		var threads = MAIN.threads[user.id];
		if (threads) {
			for (var key in threads)
				msg.threads.push(FUNC.publicthread(threads[key]));
		}

		client.send(msg);

		if (FUNC.realtime_bind(client)) {
			user.online = true;
			user.dtlogged = NOW;
			DATA.modify('tbl_user', { dtlogged: NOW }).schema(CONF.schema).id(user.id).callback(NOOP);
			FUNC.realtime_all({ type: 'online', id: user.id, online: true });
			EMIT('messenger.open', user, client);
		}
	});

	$.on('close', function(client) {
		var user = MAIN.users[client.user.id];
		if (FUNC.realtime_unbind(client) && user) {
			user.online = false;
			FUNC.realtime_all({ type: 'online', id: user.id, online: false });
			EMIT('messenger.close', user, client);
		}
	});

	$.on('message', function(client, msg) {

		var user = MAIN.users[client.user.id];
		if (!user || !msg || typeof(msg.type) !== 'string')
			return;

		EMIT('messenger.data', user, client, msg);

		var thread;

		switch (msg.type) {

			// The person opened a conversation (or left all of them: "targetid" is empty)
			case 'open':
				var conversation = msg.targetid ? FUNC.conversation(user, msg.kind, msg.targetid) : null;
				client.kind = conversation ? conversation.kind : null;
				client.targetid = conversation ? conversation.targetid : null;
				client.visible = msg.visible !== false;
				if (conversation && client.visible)
					read(user, conversation);
				break;

			// The window of the browser was hidden or shown again
			case 'visible':
				client.visible = msg.value !== false;
				if (client.visible && client.targetid) {
					conversation = FUNC.conversation(user, client.kind, client.targetid);
					conversation && read(user, conversation);
				}
				break;

			case 'typing':
				if (!client.targetid || user.isblocked)
					return;
				conversation = FUNC.conversation(user, client.kind, client.targetid);
				if (conversation) {
					var typing = { type: 'typing', userid: user.id, kind: conversation.kind, targetid: conversation.kind === 'channel' ? conversation.targetid : user.id };
					for (var userid of FUNC.recipients(user, conversation)) {
						if (userid !== user.id)
							FUNC.realtime_send(userid, typing);
					}
				}
				break;

			// Pins a message for everybody, or unpins it
			case 'pin':
				FUNC.pin(user, msg.messageid).catch(function(e) {
					client.send({ type: 'error', error: socketerror(user, e) });
				});
				break;

			// Adds or takes away a reaction
			case 'react':
				FUNC.react(user, msg.messageid, msg.emoji).catch(function(e) {
					client.send({ type: 'error', error: socketerror(user, e) });
				});
				break;

			// The person sees the open thread: its new answers are read
			case 'threadread':
				typeof(msg.parentid) === 'string' && FUNC.followread(user.id, msg.parentid).catch(ERROR('Messenger: follow'));
				break;

			// Removes an own message (an administrator any message)
			case 'remove':
				FUNC.remove(user, msg.messageid).catch(function(e) {
					client.send({ type: 'error', error: socketerror(user, e) });
				});
				break;

			case 'send':
				msg.mobile = client.mobile;
				FUNC.send(user, msg).catch(function(e) {
					client.send({ type: 'error', ref: msg.ref, error: socketerror(user, e) });
				});
				break;

			// Mute or unmute a conversation for an hour
			case 'mute':
				conversation = FUNC.conversation(user, msg.kind, msg.targetid);
				if (conversation) {
					thread = FUNC.thread(user.id, conversation.targetid);
					thread.dtmute = FUNC.ismuted(thread) ? null : NOW.add('1 hour');
					FUNC.thread_save(thread);
					FUNC.realtime_send(user.id, { type: 'thread', thread: FUNC.publicthread(thread) });
				}
				break;

			// Mark as unread
			case 'unread':
				conversation = FUNC.conversation(user, msg.kind, msg.targetid);
				if (conversation) {
					thread = FUNC.thread(user.id, conversation.targetid);
					thread.unread = Math.max(thread.unread, 1);
					FUNC.thread_save(thread);
					FUNC.realtime_send(user.id, { type: 'thread', thread: FUNC.publicthread(thread) });
				}
				break;

			// Hide a direct conversation from the list until a new message comes
			case 'hide':
				if (MAIN.users[msg.targetid]) {
					thread = FUNC.thread(user.id, msg.targetid);
					thread.isrecent = false;
					thread.unread = 0;
					FUNC.thread_save(thread);
					FUNC.realtime_send(user.id, { type: 'thread', thread: FUNC.publicthread(thread) });
				}
				break;
		}
	});
}

// The person reads a conversation: no unread messages, a direct one is shown in the list
// A text for the person in their language, or the number of the error
// The error of a socket message in words the person understands
function socketerror(user, e) {
	var language = user.language || CONF.language || '';
	if (typeof(e) === 'string')
		return TRANSLATE(language, e);
	if (e === 401)
		return TRANSLATE(language, '@(You cannot do this.)');
	if (e === 404)
		return TRANSLATE(language, '@(The message is not there anymore.)');
	e instanceof Error && ERROR('Messenger: socket')(e);
	return TRANSLATE(language, '@(Something went wrong. Try it again.)');
}

function read(user, conversation) {
	FUNC.markread(user, conversation);
	var thread = FUNC.thread(user.id, conversation.targetid);
	if (thread.unread || (conversation.kind === 'user' && !thread.isrecent && user.id !== conversation.targetid)) {
		thread.unread = 0;
		if (conversation.kind === 'user' && user.id !== conversation.targetid)
			thread.isrecent = true;
		FUNC.thread_save(thread);
		FUNC.realtime_send(user.id, { type: 'thread', thread: FUNC.publicthread(thread) });
	}
}

// ==================================
// Messages
// ==================================

NEWACTION('Messages|list', {
	name: 'Messages of a conversation',
	route: '+API ?',
	input: '*kind:{channel|user}, *id:String, before:Date, q:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		var conversation = FUNC.conversation(user, model.kind, model.id);

		if (!conversation) {
			$.invalid(404);
			return;
		}

		var builder = DATA.find('tbl_message').schema(CONF.schema);
		builder.fields('id,threadid,userid,body,files,isrobot,ismobile,issecret,isedited,replyid,preview,ispinned,replies,dtreplied,dtupdated,dtcreated');
		builder.where('threadid', conversation.threadid);
		// The answers of threads are in their threads
		builder.where('parentid IS NULL');
		builder.where('(dtexpire IS NULL OR dtexpire>timezone(\'utc\'::text, now()))');

		if (model.q)
			builder.search('search', model.q.toSearch());

		if (model.before)
			builder.where('dtcreated', '<', model.before);

		builder.sort('dtcreated', true);
		builder.take(PAGE);

		var items = await builder.promise($);
		items.reverse();

		// Reactions and the messages the replies answer
		var reactions = await FUNC.reactions(items.map(m => m.id));
		var replyids = [];

		for (var m of items) {
			m.reactions = reactions[m.id] || null;
			m.replyid && replyids.indexOf(m.replyid) === -1 && replyids.push(m.replyid);
		}

		if (replyids.length) {
			var replies = await DATA.find('tbl_message').schema(CONF.schema).fields('id,userid,body,files').in('id', replyids).where('threadid', conversation.threadid).promise($);
			for (var m of items) {
				var reply = m.replyid ? replies.findItem('id', m.replyid) : null;
				if (reply)
					m.reply = FUNC.replyinfo(reply);
			}
		}

		$.callback({ items: items, more: items.length === PAGE, reads: FUNC.reads(user, conversation) });
	}
});

// Finds messages in every conversation of the person: the newest 50
NEWACTION('Messages|search', {
	name: 'Find messages in every conversation',
	route: '+API ?',
	input: '*q:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		var q = model.q.trim().max(100).toSearch();

		if (q.length < 2) {
			$.callback([]);
			return;
		}

		// The conversations of the person: the channels they can see and the direct ones
		var threads = {};
		for (var channel of MAIN.channels) {
			if (FUNC.canchannel(user, channel))
				threads[channel.id] = { kind: 'channel', id: channel.id, name: channel.name, linker: channel.linker };
		}
		for (var id in MAIN.users) {
			var other = MAIN.users[id];
			threads[FUNC.pair(user.id, id)] = { kind: 'user', id: id, name: other.name, linker: other.linker };
		}

		var builder = DATA.find('tbl_message').schema(CONF.schema);
		builder.fields('id,threadid,userid,body,files,parentid,dtcreated');
		builder.in('threadid', Object.keys(threads));
		builder.where('(dtexpire IS NULL OR dtexpire>timezone(\'utc\'::text, now()))');
		builder.search('search', q);
		builder.sort('dtcreated', true);
		builder.take(50);

		var items = await builder.promise($);
		for (var m of items)
			m.conversation = threads[m.threadid];

		$.callback(items);
	}
});

// A message and its thread of answers (a thread has 500 answers at most on the screen)
NEWACTION('Messages|thread', {
	name: 'Thread of a message',
	route: '+API ?',
	input: '*kind:{channel|user}, *id:String, *parentid:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		var conversation = FUNC.conversation(user, model.kind, model.id);

		if (!conversation) {
			$.invalid(404);
			return;
		}

		var fields = 'id,threadid,userid,body,files,isrobot,ismobile,isedited,replyid,preview,parentid,replies,dtupdated,dtcreated';
		var parent = await DATA.read('tbl_message').schema(CONF.schema).fields(fields).id(model.parentid).where('threadid', conversation.threadid).where('parentid IS NULL').promise($);

		if (!parent) {
			$.invalid(404);
			return;
		}

		var builder = DATA.find('tbl_message').schema(CONF.schema);
		builder.fields(fields);
		builder.where('threadid', conversation.threadid);
		builder.where('parentid', parent.id);
		builder.sort('dtcreated', true);
		builder.take(500);

		var items = await builder.promise($);
		items.reverse();

		// The answers are seen now
		await FUNC.followread(user.id, parent.id);

		var reactions = await FUNC.reactions([parent.id].concat(items.map(m => m.id)));
		parent.reactions = reactions[parent.id] || null;
		for (var m of items)
			m.reactions = reactions[m.id] || null;

		$.callback({ parent: parent, items: items, reads: FUNC.reads(user, conversation) });
	}
});

NEWACTION('Messages|pins', {
	name: 'Pinned messages of a conversation',
	route: '+API ?',
	input: '*kind:{channel|user}, *id:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		var conversation = FUNC.conversation(user, model.kind, model.id);

		if (!conversation) {
			$.invalid(404);
			return;
		}

		var builder = DATA.find('tbl_message').schema(CONF.schema);
		builder.fields('id,userid,body,files,pinnedby,dtpinned,dtcreated');
		builder.where('threadid', conversation.threadid);
		builder.where('ispinned', true);
		builder.where('(dtexpire IS NULL OR dtexpire>timezone(\'utc\'::text, now()))');
		builder.sort('dtpinned', true);
		builder.take(50);
		$.callback(await builder.promise($));
	}
});

NEWACTION('Messages|files', {
	name: 'Files of a conversation',
	route: '+API ?',
	input: '*kind:{channel|user}, *id:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		var conversation = FUNC.conversation(user, model.kind, model.id);

		if (!conversation) {
			$.invalid(404);
			return;
		}

		var builder = DATA.find('tbl_message').schema(CONF.schema);
		builder.fields('id,userid,files,parentid,dtcreated');
		builder.where('threadid', conversation.threadid);
		builder.where('files IS NOT NULL');
		builder.where('(dtexpire IS NULL OR dtexpire>timezone(\'utc\'::text, now()))');
		builder.sort('dtcreated', true);
		builder.take(300);

		var response = await builder.promise($);
		var output = [];

		for (var message of response) {
			for (var file of message.files) {
				file.messageid = message.id;
				file.parentid = message.parentid;
				file.userid = message.userid;
				file.dtcreated = message.dtcreated;
				output.push(file);
			}
		}

		$.callback(output);
	}
});

// Sends a message from code (a robot, another app through the pipe): the person must exist
NEWACTION('Messages|send', {
	name: 'Send a message',
	route: '+API ?',
	input: '*kind:{channel|user}, *targetid:String, id:String, body:String, files:[Object], secret:Boolean, reply:String, parentid:String',
	user: true,
	action: async function($, model) {
		try {
			var message = await FUNC.send(FUNC.me($), model);
			$.success(message.id);
		} catch (e) {
			FUNC.invalid($, e);
		}
	}
});

// ==================================
// Files
// ==================================

async function upload($) {

	var output = [];

	for (var file of $.files) {
		var id = UID();
		var meta = await file.fs('files', id);
		output.push(fileinfo(id, meta));
	}

	$.json(output);
}

function fileinfo(id, meta) {
	var obj = {};
	obj.name = meta.name;
	obj.url = '/download/{0}.{1}'.format(id.sign(MAIN.db.secret), meta.ext);
	obj.size = meta.size;
	obj.type = meta.type;
	if (meta.width) {
		obj.width = meta.width;
		obj.height = meta.height;
	}
	return obj;
}

// The ids are signed: nobody can guess the address of a file. Only images are shown in the browser,
// every other file is downloaded (an HTML or SVG file must not run on the address of the app).
function download($) {

	var name = $.split[1] || '';
	var index = name.lastIndexOf('.');
	var hash = index === -1 ? name : name.substring(0, index);
	var ext = index === -1 ? '' : name.substring(index + 1).toLowerCase();
	var id = hash.substring(0, hash.indexOf('-', 10));

	if (id && hash === id.sign(MAIN.db.secret))
		$.filefs('files', id, !SAFE_INLINE[ext]);
	else
		$.invalid(404);
}

// ==================================
// Cleaning
// ==================================

ON('service', function(counter) {

	if (counter % 10 !== 0)
		return;

	// Secret messages expire after a day, their reactions go with them
	DATA.remove('tbl_message').schema(CONF.schema).where('dtexpire<timezone(\'utc\'::text, now())').callback(function() {
		if (counter % 60 === 0)
			DATA.query('DELETE FROM "{0}"."tbl_reaction" r WHERE NOT EXISTS (SELECT 1 FROM "{0}"."tbl_message" m WHERE m.id=r.messageid)'.format(CONF.schema)).callback(NOOP);
	});

	// The end of a mute is sent to the person
	for (var userid in MAIN.threads) {
		var threads = MAIN.threads[userid];
		for (var key in threads) {
			var thread = threads[key];
			if (thread.dtmute && thread.dtmute < NOW) {
				thread.dtmute = null;
				FUNC.thread_save(thread);
				FUNC.realtime_send(userid, { type: 'thread', thread: FUNC.publicthread(thread) });
			}
		}
	}
});

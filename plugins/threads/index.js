exports.icon = 'ti ti-comments';
exports.name = '@(Threads)';
exports.position = 15;
exports.visible = () => true;

// ==================================
// Threads a person follows
// ==================================

// A person follows a thread when they wrote its message, answered in it or were mentioned in an answer. The answers
// are not unread messages of the conversation: they are counted here, per thread.

// The new answers of a person in every thread, sent to their open windows
FUNC.followcount = async function(userids) {

	if (!userids.length)
		return;

	var rows = await DATA.query('SELECT userid, SUM(unread)::int AS unread FROM "{0}"."tbl_follow" WHERE userid=ANY($1) GROUP BY userid'.format(CONF.schema), [userids]).promise();

	for (var userid of userids) {
		var row = rows.findItem('userid', userid);
		FUNC.realtime_send(userid, { type: 'follows', unread: row ? row.unread : 0 });
	}
};

// A new answer: one more for every follower, none for its author
FUNC.follow = async function(authorid, parentid, threadid, followers, date) {

	if (followers.indexOf(authorid) === -1)
		followers = followers.concat([authorid]);

	await DATA.query('INSERT INTO "{0}"."tbl_follow" (userid,parentid,threadid,unread,dtreplied) SELECT u, $2, $3, CASE WHEN u=$4 THEN 0 ELSE 1 END, $5 FROM unnest($1::text[]) u ON CONFLICT (userid,parentid) DO UPDATE SET unread=CASE WHEN EXCLUDED.userid=$4 THEN 0 ELSE "tbl_follow".unread+1 END, dtreplied=$5'.format(CONF.schema), [followers, parentid, threadid, authorid, date]).promise();

	await FUNC.followcount(followers);
};

// The person has seen the answers of a thread
FUNC.followread = async function(userid, parentid) {
	var rows = await DATA.query('UPDATE "{0}"."tbl_follow" SET unread=0 WHERE userid=$1 AND parentid=$2 AND unread>0 RETURNING userid'.format(CONF.schema), [userid, parentid]).promise();
	rows.length && await FUNC.followcount([userid]);
};

// The message of the thread was removed
FUNC.unfollow = async function(parentid) {
	var rows = await DATA.query('DELETE FROM "{0}"."tbl_follow" WHERE parentid=$1 RETURNING userid'.format(CONF.schema), [parentid]).promise();
	rows.length && await FUNC.followcount(rows.map(n => n.userid));
};

NEWACTION('Threads|count', {
	name: 'New answers in the threads I follow',
	route: '+API ?',
	user: true,
	action: async function($) {
		var rows = await DATA.query('SELECT COALESCE(SUM(unread),0)::int AS unread FROM "{0}"."tbl_follow" WHERE userid=$1'.format(CONF.schema), [$.user.id]).promise($);
		$.callback({ unread: rows.length ? rows[0].unread : 0 });
	}
});

// The threads I follow, the newest answer first (100 at most)
NEWACTION('Threads|list', {
	name: 'Threads I follow',
	route: '+API ?',
	user: true,
	action: async function($) {

		var user = FUNC.me($);
		var follows = await DATA.find('tbl_follow').schema(CONF.schema).fields('parentid,threadid,unread,dtreplied').where('userid', user.id).sort('dtreplied', true).take(100).promise($);
		var output = [];

		if (!follows.length) {
			$.callback(output);
			return;
		}

		var messages = await DATA.find('tbl_message').schema(CONF.schema).fields('id,threadid,userid,body,files,replies,dtcreated').in('id', follows.map(n => n.parentid)).promise($);

		for (var follow of follows) {

			var message = messages.findItem('id', follow.parentid);
			var conversation = message ? FUNC.conversationbythread(user, message.threadid) : null;

			// A channel the person cannot see anymore
			if (!conversation)
				continue;

			var item = {};
			item.id = message.id;
			item.userid = message.userid;
			item.body = message.body;
			item.files = message.files;
			item.replies = message.replies;
			item.unread = follow.unread;
			item.dtcreated = message.dtcreated;
			item.dtreplied = follow.dtreplied;

			if (conversation.kind === 'channel')
				item.conversation = { kind: 'channel', id: conversation.targetid, name: conversation.channel.name, linker: conversation.channel.linker };
			else {
				var other = MAIN.users[conversation.targetid];
				item.conversation = { kind: 'user', id: conversation.targetid, name: other ? other.name : '', linker: other ? other.linker : '' };
			}

			output.push(item);
		}

		$.callback(output);
	}
});

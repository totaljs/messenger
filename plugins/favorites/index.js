exports.icon = 'ti ti-heart';
exports.name = '@(Favorites)';
exports.position = 20;
exports.visible = () => true;

NEWACTION('Favorites|list', {
	name: 'My favorite messages',
	route: '+API ?',
	user: true,
	action: async function($) {
		var items = await DATA.find('tbl_favorite').schema(CONF.schema).fields('id,messageid,authorid,threadid,body,files,dtmessage,dtcreated').where('userid', $.user.id).sort('dtcreated', true).take(500).promise($);
		$.callback(items);
	}
});

// A copy of the message is kept: a favorite stays when the message expires or changes
NEWACTION('Favorites|create', {
	name: 'Add a message to favorites',
	route: '+API ?',
	input: '*messageid:String',
	user: true,
	action: async function($, model) {

		var user = FUNC.me($);
		var message = await DATA.read('tbl_message').schema(CONF.schema).fields('id,threadid,userid,body,files,dtcreated').id(model.messageid).error(404).promise($);

		if (!FUNC.conversationbythread(user, message.threadid)) {
			$.invalid(404);
			return;
		}

		var exists = await DATA.check('tbl_favorite').schema(CONF.schema).where('userid', user.id).where('messageid', message.id).promise($);
		if (exists) {
			$.success();
			return;
		}

		var favorite = {};
		favorite.id = UID();
		favorite.userid = user.id;
		favorite.messageid = message.id;
		favorite.authorid = message.userid;
		favorite.threadid = message.threadid;
		favorite.body = message.body;
		favorite.files = message.files ? JSON.stringify(message.files) : null;
		favorite.dtmessage = message.dtcreated;
		favorite.dtcreated = NOW;
		await DATA.insert('tbl_favorite', favorite).schema(CONF.schema).promise($);
		$.success(favorite.id);
	}
});

NEWACTION('Favorites|remove', {
	name: 'Remove a favorite',
	route: '+API ?',
	input: '*id:String',
	user: true,
	action: async function($, model) {
		await DATA.remove('tbl_favorite').schema(CONF.schema).id(model.id).where('userid', $.user.id).error(404).promise($);
		$.success();
	}
});

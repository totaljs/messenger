exports.icon = 'ti ti-hashtag';
exports.name = '@(Channels)';
exports.position = 60;
exports.visible = user => !!(user.sa || user.issa || (user.permissions && user.permissions.includes('admin')));

NEWACTION('Channels|save', {
	name: 'Save a channel',
	route: '+API ?',
	input: 'id:String, *name:String, description:String',
	user: true,
	action: async function($, model) {

		if (!FUNC.isadmin($)) {
			$.invalid(401);
			return;
		}

		model.name = model.name.max(40);
		model.description = (model.description || '').max(200);

		try {
			var channel = await FUNC.channel_save(model);
			$.success(channel.id);
		} catch (e) {
			FUNC.invalid($, e);
		}
	}
});

NEWACTION('Channels|remove', {
	name: 'Remove a channel',
	route: '+API ?',
	input: '*id:String',
	user: true,
	action: async function($, model) {

		if (!FUNC.isadmin($)) {
			$.invalid(401);
			return;
		}

		if (await FUNC.channel_remove(model.id))
			$.success();
		else
			$.invalid(404);
	}
});

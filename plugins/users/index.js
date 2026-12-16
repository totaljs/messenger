exports.icon = 'ti ti-users';
exports.name = '@(People)';
exports.position = 50;
exports.visible = user => !!(user.sa || user.issa || (user.permissions && user.permissions.includes('admin')));

NEWACTION('Users|list', {
	name: 'People',
	route: '+API ?',
	user: true,
	action: function($) {

		if (!FUNC.isadmin($)) {
			$.invalid(401);
			return;
		}

		var items = [];
		for (var id in MAIN.users) {
			var user = MAIN.users[id];
			var item = FUNC.publicuser(user);
			item.email = user.email;
			item.isop = user.isop;
			item.issa = user.issa;
			item.channels = user.channels;
			items.push(item);
		}

		items.quicksort('name');
		$.callback(items);
	}
});

NEWACTION('Users|read', {
	name: 'Read a person',
	route: '+API ?',
	input: '*id:String',
	user: true,
	action: function($, model) {

		var user = FUNC.isadmin($) ? MAIN.users[model.id] : null;
		if (!user) {
			$.invalid(404);
			return;
		}

		var model = FUNC.publicuser(user);
		model.email = user.email;
		model.isop = user.isop;
		model.issa = user.issa;
		model.isnotify = user.isnotify;
		model.channels = user.channels || [];
		model.password = '';
		$.callback(model);
	}
});

NEWACTION('Users|save', {
	name: 'Save a person',
	route: '+API ?',
	input: 'id:String, *name:String, email:Email, password:String, status:String, position:String, department:String, channels:[String], issa:Boolean, isblocked:Boolean, isnotify:Boolean',
	user: true,
	action: async function($, model) {

		if (!FUNC.isadmin($)) {
			$.invalid(401);
			return;
		}

		var user = model.id ? MAIN.users[model.id] : null;

		if (model.id && !user) {
			$.invalid(404);
			return;
		}

		// Name and e-mail of people of the OpenPlatform come from the OpenPlatform
		if (user && user.isop) {
			delete model.name;
			delete model.email;
			delete model.password;
		} else {

			if (!model.email) {
				$.invalid('email');
				return;
			}

			if (!user && !model.password) {
				$.invalid('password');
				return;
			}

			if (model.password && model.password.length < 8) {
				$.invalid('@(The password must have at least 8 characters)');
				return;
			}
		}

		// The administrator cannot block or degrade himself
		if (user && user.id === $.user.id) {
			model.isblocked = false;
			model.issa = user.issa;
		}

		model.channels = (model.channels || []).filter(id => MAIN.channels.findItem('id', id));

		try {
			user = await FUNC.user_save(model);
		} catch (e) {
			FUNC.invalid($, e);
			return;
		}

		if (user.isblocked) {
			var clients = MAIN.clients[user.id];
			if (clients) {
				for (var client of clients)
					client.close(4001, 'blocked');
			}
		}

		$.success(user.id);
	}
});

NEWACTION('Users|remove', {
	name: 'Remove a person',
	route: '+API ?',
	input: '*id:String',
	user: true,
	action: async function($, model) {

		if (!FUNC.isadmin($) || model.id === $.user.id) {
			$.invalid(401);
			return;
		}

		if (await FUNC.user_remove(model.id))
			$.success();
		else
			$.invalid(404);
	}
});

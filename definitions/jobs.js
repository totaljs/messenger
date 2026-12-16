// Every morning the people with notifications get an e-mail with the conversations that have new unread messages
CRON('0 8 * * *', function() {
	FUNC.notifyunread().catch(ERROR('Messenger: notifications'));
});

FUNC.notifyunread = async function() {

	if (!CONF.smtp || !CONF.smtp.server)
		return;

	var url = (CONF.url || '').replace(/\/$/, '');

	for (var id in MAIN.users) {

		var user = MAIN.users[id];
		if (!user.isnotify || !user.email || user.isblocked)
			continue;

		var threads = MAIN.threads[id];
		if (!threads)
			continue;

		var model = { name: user.name, url: url, items: [], count: 0 };

		for (var key in threads) {
			var thread = threads[key];
			if (!thread.unread || thread.isunsubscribed)
				continue;

			var channel = MAIN.channels.findItem('id', key);
			var target = channel ? null : MAIN.users[key];

			if (channel && FUNC.canchannel(user, channel))
				model.items.push({ name: '#' + channel.name, count: thread.unread, url: url + '/channels/' + channel.linker + '/' });
			else if (target)
				model.items.push({ name: target.name, count: thread.unread, url: url + '/users/' + target.linker + '/' });
			else
				continue;

			model.count += thread.unread;
		}

		// Only when the count changed since the last e-mail
		if (!model.count || user.notifiedcount === model.count)
			continue;

		user.notifiedcount = model.count;
		var language = user.language || CONF.language || '';
		MAIL(user.email, TRANSLATE(language, '@(Unread messages in {0})').format(CONF.name), 'mail/unread', model, language);
		await DATA.modify('tbl_user', { dtnotified: NOW }).schema(CONF.schema).id(user.id).promise();
	}
};

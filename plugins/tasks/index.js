exports.icon = 'ti ti-check-circle';
exports.name = '@(My tasks)';
exports.position = 10;
exports.visible = () => true;
exports.welcome = true;

NEWACTION('Tasks|list', {
	name: 'My tasks',
	route: '+API ?',
	user: true,
	action: async function($) {
		var items = await DATA.find('tbl_task').schema(CONF.schema).fields('id,body,isdone,dtdone,dtcreated').where('userid', $.user.id).where('(isdone=FALSE OR dtdone>timezone(\'utc\'::text, now())-interval \'7 days\')').sort('dtcreated', true).take(500).promise($);
		$.callback(items);
	}
});

NEWACTION('Tasks|create', {
	name: 'Create a task',
	route: '+API ?',
	input: '*body:String',
	user: true,
	action: async function($, model) {
		var task = {};
		task.id = UID();
		task.userid = $.user.id;
		task.body = model.body.max(500);
		task.dtcreated = NOW;
		await DATA.insert('tbl_task', task).schema(CONF.schema).promise($);
		$.success(task.id);
	}
});

NEWACTION('Tasks|done', {
	name: 'Finish or reopen a task',
	route: '+API ?',
	input: '*id:String, isdone:Boolean',
	user: true,
	action: async function($, model) {
		await DATA.modify('tbl_task', { isdone: model.isdone === true, dtdone: model.isdone ? NOW : null }).schema(CONF.schema).id(model.id).where('userid', $.user.id).error(404).promise($);
		$.success();
	}
});

NEWACTION('Tasks|remove', {
	name: 'Remove a task',
	route: '+API ?',
	input: '*id:String',
	user: true,
	action: async function($, model) {
		await DATA.remove('tbl_task').schema(CONF.schema).id(model.id).where('userid', $.user.id).error(404).promise($);
		$.success();
	}
});

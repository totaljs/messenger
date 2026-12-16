// ==================================
// Link previews
// ==================================

// The server reads the linked page, never the browser of the readers: the site does not learn who reads the message.
// Only public addresses are read (checked when the connection is made, so a name that changes its address cannot lead inside),
// with a short timeout, a size limit and at most three redirects. The picture is copied to the files of the app.

var PREVIEW_HTML = 512 * 1024;
var PREVIEW_IMAGE = 2 * 1024 * 1024;
var PREVIEW_TIMEOUT = 6000;
var PREVIEW_CACHE = {};
var PREVIEW_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
var REG_URL = /https?:\/\/[^\s<>()"'`]+/i;

function ipv4public(ip) {
	var n = ip.split('.').map(Number);
	if (n.length !== 4 || n.some(v => isNaN(v) || v < 0 || v > 255))
		return false;
	var a = n[0];
	var b = n[1];
	if (a === 0 || a === 10 || a === 127 || a >= 224)
		return false;
	if (a === 100 && b >= 64 && b <= 127)
		return false;
	if (a === 169 && b === 254)
		return false;
	if (a === 172 && b >= 16 && b <= 31)
		return false;
	if (a === 192 && (b === 168 || (b === 0 && n[2] === 0) || (b === 0 && n[2] === 2)))
		return false;
	if (a === 198 && (b === 18 || b === 19 || (b === 51 && n[2] === 100)))
		return false;
	if (a === 203 && b === 0 && n[2] === 113)
		return false;
	return true;
}

FUNC.ispublicip = function(ip) {
	ip = (ip || '').toLowerCase();
	if (ip.indexOf(':') === -1)
		return ipv4public(ip);
	// An IPv4 address written as IPv6
	var mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
	if (mapped)
		return ipv4public(mapped[1]);
	if (ip === '::' || ip === '::1' || ip.indexOf('::ffff:') === 0)
		return false;
	// Unique local, link local, multicast, documentation, NAT64 and other translations
	return !(/^(f[c-d]|fe[89ab]|ff|2001:db8|64:ff9b|100::|2002:)/).test(ip);
};

// Used by the connection itself: every address of the name must be public
FUNC.safelookup = function(hostname, options, callback) {
	if (typeof(options) === 'function') {
		callback = options;
		options = {};
	}
	Total.Dns.lookup(hostname, { all: true }, function(err, addresses) {
		if (err)
			return callback(err);
		if (!addresses.length || addresses.some(item => !FUNC.ispublicip(item.address)))
			return callback(new Error('The address is not public'));
		if (options && options.all)
			callback(null, addresses);
		else
			callback(null, addresses[0].address, addresses[0].family);
	});
};

// Reads a public http(s) address: callback(err, { url, type, buffer })
FUNC.safefetch = function(url, opt, callback, redirects) {

	var uri;

	try {
		uri = new URL(url);
	} catch (e) {
		return callback(new Error('Invalid address'));
	}

	if ((uri.protocol !== 'https:' && uri.protocol !== 'http:') || uri.username || uri.password || (uri.port && uri.port !== '80' && uri.port !== '443'))
		return callback(new Error('Invalid address'));

	var done = false;
	var finish = function(err, response) {
		if (!done) {
			done = true;
			callback(err, response);
		}
	};

	var headers = {};
	headers['user-agent'] = 'Mozilla/5.0 (compatible; MessengerPreview/1.0)';
	headers.accept = opt.accept || '*/*';
	headers['accept-language'] = opt.language || 'en';

	var req = (uri.protocol === 'https:' ? Total.Https : Total.Http).request(uri, { method: 'GET', headers: headers, lookup: FUNC.safelookup, timeout: PREVIEW_TIMEOUT }, function(res) {

		if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
			res.resume();
			if ((redirects || 0) >= 3)
				return finish(new Error('Too many redirects'));
			var next;
			try {
				next = new URL(res.headers.location, uri).href;
			} catch (e) {
				return finish(new Error('Invalid redirect'));
			}
			return FUNC.safefetch(next, opt, finish, (redirects || 0) + 1);
		}

		var type = (res.headers['content-type'] || '').toLowerCase();

		if (res.statusCode !== 200 || (opt.type && !opt.type(type))) {
			res.resume();
			return finish(new Error('Not usable'));
		}

		var size = 0;
		var chunks = [];
		var stop = false;

		res.on('data', function(chunk) {
			if (stop)
				return;
			size += chunk.length;
			chunks.push(chunk);
			// The head of a page is enough: the rest is not read
			if (size >= opt.max) {
				stop = true;
				if (opt.cut) {
					req.destroy();
					finish(null, { url: uri.href, type: type, buffer: Buffer.concat(chunks) });
				} else {
					req.destroy();
					finish(new Error('Too big'));
				}
			}
		});

		res.on('end', () => finish(null, { url: uri.href, type: type, buffer: Buffer.concat(chunks) }));
		res.on('error', finish);
	});

	req.on('timeout', () => req.destroy(new Error('Timeout')));
	req.on('error', finish);
	req.end();
};

function decode(value) {
	return (value || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, function(text, code) {
		switch (code.toLowerCase()) {
			case 'amp': return '&';
			case 'lt': return '<';
			case 'gt': return '>';
			case 'quot': return '"';
			case 'apos': return '\'';
			case 'nbsp': return ' ';
		}
		var num = code.charAt(1).toLowerCase() === 'x' ? parseInt(code.substring(2), 16) : parseInt(code.substring(1), 10);
		return num > 0 && num < 0x10FFFF ? String.fromCodePoint(num) : '';
	}).replace(/\s+/g, ' ').trim();
}

function parsehead(html) {

	var meta = {};
	var head = html.substring(0, PREVIEW_HTML);
	var end = head.search(/<\/head>/i);
	if (end !== -1)
		head = head.substring(0, end);

	var tags = head.match(/<meta\s[^>]*>/gi) || [];
	for (var tag of tags) {
		var key = tag.match(/\s(?:property|name)\s*=\s*["']?([^"'\s>]+)/i);
		var content = tag.match(/\scontent\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
		if (key && content) {
			key = key[1].toLowerCase();
			if (meta[key] == null)
				meta[key] = decode(content[2] != null ? content[2] : content[3] != null ? content[3] : content[4]);
		}
	}

	var title = head.match(/<title[^>]*>([^<]*)<\/title>/i);

	var output = {};
	output.title = (meta['og:title'] || meta['twitter:title'] || (title ? decode(title[1]) : '')).max(160);
	output.description = (meta['og:description'] || meta['twitter:description'] || meta.description || '').max(300);
	output.site = (meta['og:site_name'] || '').max(80);
	output.image = meta['og:image:secure_url'] || meta['og:image'] || meta['twitter:image'] || meta['twitter:image:src'] || '';
	return output;
}

// The first address of a message, not inside code
FUNC.firstlink = function(body) {
	if (!body)
		return '';
	var text = body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
	var match = text.match(REG_URL);
	return match ? match[0].replace(/[.,;:!?*_~]+$/, '') : '';
};

function saveimage(url, base, callback) {

	var src;
	try {
		src = new URL(url, base).href;
	} catch (e) {
		return callback(null, '');
	}

	FUNC.safefetch(src, { max: PREVIEW_IMAGE, accept: 'image/*', type: type => !!PREVIEW_TYPES[type.split(';')[0].trim()] }, function(err, response) {
		if (err || !response.buffer.length)
			return callback(null, '');
		var ext = PREVIEW_TYPES[response.type.split(';')[0].trim()];
		var id = UID();
		FILESTORAGE('files').save(id, 'preview.' + ext, response.buffer).then(function(meta) {
			callback(null, '/download/{0}.{1}'.format(id.sign(MAIN.db.secret), meta.ext || ext));
		}, () => callback(null, ''));
	});
}

// callback(preview or null); the same address is read once a day at most
FUNC.linkpreview = function(url, language, callback) {

	var now = Date.now();
	var cached = PREVIEW_CACHE[url];
	if (cached && cached.expire > now)
		return callback(cached.value);

	var keys = Object.keys(PREVIEW_CACHE);
	if (keys.length > 500) {
		for (var key of keys) {
			if (PREVIEW_CACHE[key].expire < now || keys.length-- > 400)
				delete PREVIEW_CACHE[key];
		}
	}

	var save = function(value) {
		PREVIEW_CACHE[url] = { value: value, expire: now + (value ? 86400000 : 3600000) };
		callback(value);
	};

	FUNC.safefetch(url, { max: PREVIEW_HTML, cut: true, language: language, accept: 'text/html,application/xhtml+xml', type: type => type.indexOf('html') !== -1 }, function(err, response) {

		if (err)
			return save(null);

		var charset = (response.type.match(/charset=([\w-]+)/) || EMPTYARRAY)[1] || '';
		var html = response.buffer.toString((/^(iso-8859-1|latin1|windows-1252)$/i).test(charset) ? 'latin1' : 'utf8');
		var info = parsehead(html);

		if (!info.title)
			return save(null);

		var preview = { url: response.url, title: info.title, description: info.description, site: info.site || new URL(response.url).hostname.replace(/^www\./, ''), image: '' };

		if (!info.image)
			return save(preview);

		saveimage(info.image, response.url, function(err, image) {
			preview.image = image;
			save(preview);
		});
	});
};

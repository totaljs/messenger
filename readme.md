[![MIT License][license-image]][license-url]

# Messenger

A chat for teams: channels, direct messages, private tasks, favorites, files, secret messages, mentions, mute, a daily e-mail with unread messages and an administration of people and channels. It works with its own accounts and with the [OpenPlatform](https://www.totaljs.com/openplatform/).

- [Total.js 5](https://www.totaljs.com) + PostgreSQL
- jComponent v20 with the components of [componentator.com](https://componentator.com)
- light and dark theme, keyboard and screen readers
- English and Spanish
- __License__: [MIT](license.txt)

## Installation

- install [Node.js](https://nodejs.org) 20 or newer
- install [PostgreSQL](https://www.postgresql.org) and create an empty database
- `npm install`
- set the connection in the file `/config`:

```
database            : postgresql://user:password@localhost:5432/messenger
schema              : messenger
```

- `npm start` (or `node index.js 8000`)
- open `http://127.0.0.1:8000/`

On the first start Messenger creates its tables in the schema, the channel __General__ and the first account. The login page shows its e-mail address and password until you change the password in __My account__.

## Configuration

All the settings go in the file `/config`:

```
// The public address of the app (the e-mails and the OpenPlatform link to it)
url                 : https://messenger.yourdomain.com

// A daily e-mail with unread messages (08:00) for people who want it
mail_smtp           : smtp.yourdomain.com
mail_smtp_options   : {"port":465,"secure":true,"user":"","password":""}
mail_from           : messenger@yourdomain.com
```

The name of the app and the OpenPlatform tokens are in __Settings__ (administrators only).

## OpenPlatform

- open __Settings__ and turn on __Connect with the OpenPlatform__
- register the link shown there (`/openplatform.json?reqtoken=...&restoken=...`) in the OpenPlatform
- save

People of the OpenPlatform open Messenger without another password, their name, e-mail and photo come from the OpenPlatform. The own accounts keep working at the same time.

## Translations

The texts are in English in the code (`@(Text)`), the Spanish translation is in `/resources/es.resource`. Each person chooses the language in __My account__, the language of the browser is used otherwise.

## Extending Messenger

### Server

```javascript
ON('messenger.open', function(user, client) {
	// a person connected
});

ON('messenger.close', function(user, client) {
	// a person disconnected
});

ON('messenger.data', function(user, client, data) {
	// raw data from the WebSocket
});

ON('messenger.message', function(message, user, conversation) {
	// a new or edited message
});

// Sending a message (e.g. a bot)
// MAIN.users: people by their ID
var user = Object.values(MAIN.users).findItem('email', 'bot@yourdomain.com');

FUNC.send(user, {
	kind: 'channel',     // or "user" for a direct message
	targetid: 'ID',      // ID of the channel or the person
	body: 'Markdown',    // `@[Name](id)` mentions a person
	robot: true          // shown as a bot
}).then(message => console.log(message.id));
```

### Client

```javascript
ON('messenger.ready', function() {});            // connected
ON('messenger.directory', function() {});        // channels and people loaded
ON('messenger.online', function(user) {});       // someone connected or disconnected
ON('messenger.message', function(message, edited) {});
ON('messenger.typing', function(data) {});
ON('messenger.current', function(conversation) {});
```

[license-image]: https://img.shields.io/badge/license-MIT-blue.svg?style=flat
[license-url]: license.txt

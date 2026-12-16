---------------------------------------
-- SCHEMA
---------------------------------------

CREATE SCHEMA IF NOT EXISTS "{0}";

---------------------------------------
-- TABLES
---------------------------------------

CREATE TABLE "{0}"."tbl_config" (
	"id" text NOT NULL,
	"value" text,
	"type" text,
	"dtupdated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("id")
);

CREATE TABLE "{0}"."tbl_log" (
	"id" text NOT NULL,
	"type" text,
	"app" text,
	"data" text,
	"createdby" text,
	"action" text,
	"instance" text,
	"message" text,
	"url" text,
	"ip" text,
	"ua" text,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("id")
);

-- People: accounts of Messenger and people of the OpenPlatform who opened the app ("isop")
CREATE TABLE "{0}"."tbl_user" (
	"id" text NOT NULL,
	"name" text,
	"linker" text,
	"email" text,
	"password" text,
	"salt" text,
	"status" text,
	"statusemoji" text,
	"avatar" text,
	"dndfrom" text,
	"dndto" text,
	"dnduntil" timestamp,
	"timezone" text,
	"position" text,
	"department" text,
	"photo" text,
	"theme" text DEFAULT 'auto',
	"language" text,
	"locale" text,
	"notify" text,
	"channels" _text,
	"isop" bool DEFAULT false,
	"issa" bool DEFAULT false,
	"isnotify" bool DEFAULT true,
	"isblocked" bool DEFAULT false,
	"isremoved" bool DEFAULT false,
	"dtlogged" timestamp,
	"dtnotified" timestamp,
	"dtupdated" timestamp,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("id")
);

CREATE TABLE "{0}"."tbl_channel" (
	"id" text NOT NULL,
	"name" text,
	"linker" text,
	"description" text,
	"isremoved" bool DEFAULT false,
	"dtupdated" timestamp,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("id")
);

-- "threadid" is the id of a channel or, for direct messages, the ids of both people joined with "_" (sorted)
CREATE TABLE "{0}"."tbl_message" (
	"id" text NOT NULL,
	"threadid" text,
	"userid" text,
	"body" text,
	"files" jsonb,
	"search" text,
	"isrobot" bool DEFAULT false,
	"ismobile" bool DEFAULT false,
	"issecret" bool DEFAULT false,
	"isedited" bool DEFAULT false,
	"replyid" text,
	"preview" jsonb,
	"ispinned" bool DEFAULT false,
	"pinnedby" text,
	"dtpinned" timestamp,
	"parentid" text,
	"replies" int4 DEFAULT 0,
	"dtreplied" timestamp,
	"dtexpire" timestamp,
	"dtupdated" timestamp,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("id")
);

-- The state of a person in a thread: "targetid" is a channel or the other person of a direct conversation
CREATE TABLE "{0}"."tbl_thread" (
	"userid" text NOT NULL,
	"targetid" text NOT NULL,
	"lastid" text,
	"unread" int4 DEFAULT 0,
	"isrecent" bool DEFAULT false,
	"isunsubscribed" bool DEFAULT false,
	"dtmute" timestamp,
	"dtread" timestamp,
	"dtupdated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("userid", "targetid")
);

-- A thread a person follows: they wrote its message, answered or were mentioned; "unread" are the new answers
CREATE TABLE "{0}"."tbl_follow" (
	"userid" text NOT NULL,
	"parentid" text NOT NULL,
	"threadid" text,
	"unread" int4 DEFAULT 0,
	"dtreplied" timestamp,
	PRIMARY KEY ("userid", "parentid")
);

CREATE INDEX "tbl_follow_idx_parent" ON "{0}"."tbl_follow" ("parentid");

-- A browser of a person that receives Web Push notifications
CREATE TABLE "{0}"."tbl_push" (
	"endpoint" text NOT NULL,
	"userid" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("endpoint")
);

CREATE INDEX "tbl_push_idx_user" ON "{0}"."tbl_push" ("userid");

-- One emoji of one person on one message
CREATE TABLE "{0}"."tbl_reaction" (
	"messageid" text NOT NULL,
	"userid" text NOT NULL,
	"emoji" text NOT NULL,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("messageid", "userid", "emoji")
);

CREATE TABLE "{0}"."tbl_favorite" (
	"id" text NOT NULL,
	"userid" text,
	"messageid" text,
	"authorid" text,
	"threadid" text,
	"body" text,
	"files" jsonb,
	"dtmessage" timestamp,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("id")
);

CREATE TABLE "{0}"."tbl_task" (
	"id" text NOT NULL,
	"userid" text,
	"body" text,
	"isdone" bool DEFAULT false,
	"dtdone" timestamp,
	"dtcreated" timestamp DEFAULT timezone('utc'::text, now()),
	PRIMARY KEY ("id")
);

---------------------------------------
-- INDEXES
---------------------------------------

CREATE INDEX "tbl_message_idx_thread" ON "{0}"."tbl_message" USING btree ("threadid", "dtcreated" DESC);
CREATE INDEX "tbl_message_idx_files" ON "{0}"."tbl_message" USING btree ("threadid") WHERE "files" IS NOT NULL;
CREATE INDEX "tbl_message_idx_pinned" ON "{0}"."tbl_message" USING btree ("threadid") WHERE "ispinned"=true;
CREATE INDEX "tbl_message_idx_parent" ON "{0}"."tbl_message" USING btree ("parentid") WHERE "parentid" IS NOT NULL;
CREATE INDEX "tbl_message_idx_expire" ON "{0}"."tbl_message" USING btree ("dtexpire") WHERE "dtexpire" IS NOT NULL;
CREATE INDEX "tbl_favorite_idx_user" ON "{0}"."tbl_favorite" USING btree ("userid");
CREATE INDEX "tbl_task_idx_user" ON "{0}"."tbl_task" USING btree ("userid");
CREATE UNIQUE INDEX "tbl_user_idx_email" ON "{0}"."tbl_user" USING btree (lower("email")) WHERE "isremoved"=false AND "isop"=false;

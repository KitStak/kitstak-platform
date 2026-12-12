-- Who may see an uploaded image (fix list F-111). Images (profile photos, organization logos) are
-- served at /api/v1/assets/<id>; until now any signed in person who had the link could read one,
-- from any organization. This table records each upload's owner:
--   org_id       an organization logo: the members of that organization may see it
--   uploaded_by  a profile photo (org_id empty): the uploader and everyone who shares an
--                organization with them may see it
--
-- Images uploaded before this migration have no record. The ones in use are recorded from where
-- they are used: an organization's logo, or a person's photo. A link used in more than one place
-- cannot be told apart, so it gets no record and stays hidden until it is uploaded again. Unused
-- uploads stay hidden. Safe to run again.
CREATE TABLE IF NOT EXISTS "crm"."assets" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" uuid REFERENCES "core"."organization"("id") ON DELETE CASCADE,
	"uploaded_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
	"created_at" timestamptz DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assets_org_idx" ON "crm"."assets" ("org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assets_uploaded_by_idx" ON "crm"."assets" ("uploaded_by");--> statement-breakpoint
ALTER TABLE "crm"."assets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "crm"."assets" ("id", "org_id")
SELECT substring(o."logo" from '^/api/v1/assets/(.+)$'), o."id"
  FROM "core"."organization" o
 WHERE o."logo" ~ '^/api/v1/assets/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|gif|webp)$'
   AND NOT EXISTS (SELECT 1 FROM "core"."organization" o2 WHERE o2."logo" = o."logo" AND o2."id" <> o."id")
   AND NOT EXISTS (SELECT 1 FROM "core"."user" u WHERE u."image" = o."logo")
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
INSERT INTO "crm"."assets" ("id", "uploaded_by")
SELECT substring(u."image" from '^/api/v1/assets/(.+)$'), u."id"
  FROM "core"."user" u
 WHERE u."image" ~ '^/api/v1/assets/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|gif|webp)$'
   AND NOT EXISTS (SELECT 1 FROM "core"."user" u2 WHERE u2."image" = u."image" AND u2."id" <> u."id")
   AND NOT EXISTS (SELECT 1 FROM "core"."organization" o WHERE o."logo" = u."image")
ON CONFLICT ("id") DO NOTHING;

-- Crew 0010: payroll provider files (round 2 review). The export page adds ADP Workforce Now, Paychex Flex,
-- Gusto and QuickBooks Online Payroll layouts next to the two generic ones, with a per workspace earning code
-- for each bucket (regular, overtime, double time, each paid time off type) and the provider ids a file needs
-- (ADP company code and batch id, Paychex client id). Codes live on crew.settings as one jsonb object; an empty
-- object means the defaults in apps/crew/src/lib/time/provider-files.ts. Safe to run again.
ALTER TABLE "crew"."settings" ADD COLUMN IF NOT EXISTS "payroll_codes" jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "crew"."settings" DROP CONSTRAINT IF EXISTS "settings_payroll_codes_object";
ALTER TABLE "crew"."settings" ADD CONSTRAINT "settings_payroll_codes_object" CHECK (jsonb_typeof("payroll_codes") = 'object');
--> statement-breakpoint
ALTER TABLE "crew"."payroll_exports" DROP CONSTRAINT IF EXISTS "payroll_exports_format_check";
ALTER TABLE "crew"."payroll_exports" ADD CONSTRAINT "payroll_exports_format_check" CHECK ("format" IN ('generic_week', 'generic_day', 'adp_wfn', 'paychex_flex', 'gusto', 'qbo_payroll'));

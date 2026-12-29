-- The icon an http ticket panel wears (contracts/integrations.md "Ticket panels"): one emoji or
-- `lucide:<name>` from the app's list; '' wears the default globe.
ALTER TABLE ticket_panels ADD COLUMN icon text NOT NULL DEFAULT '';

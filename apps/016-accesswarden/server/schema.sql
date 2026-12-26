CREATE TABLE IF NOT EXISTS grants(
 id TEXT PRIMARY KEY, app TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
 role TEXT NOT NULL DEFAULT 'member',
 admin BOOLEAN NOT NULL DEFAULT FALSE, mfa BOOLEAN NOT NULL DEFAULT FALSE,
 external BOOLEAN NOT NULL DEFAULT FALSE, employment TEXT NOT NULL DEFAULT 'active',
 last_login DATE, last_login_known BOOLEAN NOT NULL DEFAULT TRUE,
 review TEXT NOT NULL DEFAULT 'pending');
-- Migrations for databases created before name/last_login_known existed:
ALTER TABLE grants ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
ALTER TABLE grants ADD COLUMN IF NOT EXISTS last_login_known BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS grants_app_idx ON grants(app);
CREATE INDEX IF NOT EXISTS grants_email_idx ON grants(email);
-- Admin sprawl per app (deactivated/invited admins cannot sign in):
-- SELECT app, count(*) admins FROM grants WHERE admin
--   AND employment NOT IN ('deactivated','invited') GROUP BY app HAVING count(*)>3;

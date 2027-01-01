-- AccessWarden v0.3.0: admin/mfa/external are tri-state (NULL = unknown,
-- never a false finding); employment may be 'unknown'/'revoked'.
CREATE TABLE IF NOT EXISTS grants(
 id TEXT PRIMARY KEY, app TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
 role TEXT NOT NULL DEFAULT '',
 admin BOOLEAN, mfa BOOLEAN, external BOOLEAN,
 employment TEXT NOT NULL DEFAULT 'unknown',
 last_login DATE, last_login_known BOOLEAN NOT NULL DEFAULT TRUE,
 review TEXT NOT NULL DEFAULT 'pending',
 sample BOOLEAN NOT NULL DEFAULT FALSE,
 source TEXT NOT NULL DEFAULT '', imported_at DATE,
 exception_reason TEXT NOT NULL DEFAULT '', exception_until DATE,
 leaver_match TEXT NOT NULL DEFAULT '', termination_date DATE);
CREATE TABLE IF NOT EXISTS leavers(
 id TEXT PRIMARY KEY, email TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
 termination_date DATE, source TEXT NOT NULL DEFAULT '', imported_at DATE);
-- Migrations for databases created by earlier versions:
ALTER TABLE grants ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
ALTER TABLE grants ADD COLUMN IF NOT EXISTS last_login_known BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE grants ADD COLUMN IF NOT EXISTS sample BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE grants ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';
ALTER TABLE grants ADD COLUMN IF NOT EXISTS imported_at DATE;
ALTER TABLE grants ADD COLUMN IF NOT EXISTS exception_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE grants ADD COLUMN IF NOT EXISTS exception_until DATE;
ALTER TABLE grants ADD COLUMN IF NOT EXISTS leaver_match TEXT NOT NULL DEFAULT '';
ALTER TABLE grants ADD COLUMN IF NOT EXISTS termination_date DATE;
ALTER TABLE grants ALTER COLUMN admin DROP NOT NULL;
ALTER TABLE grants ALTER COLUMN mfa DROP NOT NULL;
ALTER TABLE grants ALTER COLUMN external DROP NOT NULL;
CREATE INDEX IF NOT EXISTS grants_app_idx ON grants(app);
CREATE INDEX IF NOT EXISTS grants_email_idx ON grants(email);
-- Admin sprawl per app (leavers/deactivated/invited/revoked excluded):
-- SELECT app, count(*) admins FROM grants WHERE admin
--   AND employment NOT IN ('leaver','deactivated','invited','revoked')
--   GROUP BY app HAVING count(*)>3;

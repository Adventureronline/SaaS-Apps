CREATE TABLE IF NOT EXISTS grants(
 id TEXT PRIMARY KEY, app TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
 admin BOOLEAN NOT NULL DEFAULT FALSE, mfa BOOLEAN NOT NULL DEFAULT FALSE,
 external BOOLEAN NOT NULL DEFAULT FALSE, employment TEXT NOT NULL DEFAULT 'active',
 last_login DATE, review TEXT NOT NULL DEFAULT 'pending');
CREATE INDEX IF NOT EXISTS grants_app_idx ON grants(app);
CREATE INDEX IF NOT EXISTS grants_email_idx ON grants(email);
-- Admin sprawl per app:
-- SELECT app, count(*) admins FROM grants WHERE admin GROUP BY app HAVING count(*)>3;

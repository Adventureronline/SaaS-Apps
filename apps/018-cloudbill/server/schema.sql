CREATE TABLE IF NOT EXISTS bill_rows(id TEXT PRIMARY KEY,data JSONB NOT NULL);
CREATE INDEX IF NOT EXISTS bill_rows_month ON bill_rows((data->>'date'));
-- attribution query: SELECT data->>'team', SUM((data->>'amount')::numeric) FROM bill_rows GROUP BY 1;

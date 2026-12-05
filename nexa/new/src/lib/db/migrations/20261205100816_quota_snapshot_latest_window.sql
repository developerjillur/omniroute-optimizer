-- Quota refresh reads one latest snapshot per window, including seldom-used windows.
CREATE INDEX IF NOT EXISTS idx_quota_snapshots_latest_window
  ON quota_snapshots(connection_id, window_key, created_at DESC, id DESC);

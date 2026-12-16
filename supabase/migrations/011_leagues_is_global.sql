-- Add is_global flag to leagues table
ALTER TABLE leagues
  ADD COLUMN IF NOT EXISTS is_global BOOLEAN NOT NULL DEFAULT false;

-- Mark the "Overall" league as global (prevents leaving)
UPDATE leagues SET is_global = true WHERE name = 'Overall';

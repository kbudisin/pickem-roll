-- League chat messages
CREATE TABLE IF NOT EXISTS league_messages (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id  UUID REFERENCES leagues(id) ON DELETE CASCADE,
  user_id    UUID REFERENCES profiles(id) ON DELETE CASCADE,
  content    TEXT NOT NULL CHECK (char_length(content) <= 500),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_league_messages_league
  ON league_messages(league_id, created_at);

ALTER TABLE league_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "League members can view messages"
  ON league_messages FOR SELECT
  USING (league_id IN (
    SELECT league_id FROM league_members WHERE user_id = auth.uid()
  ));

CREATE POLICY "League members can send messages"
  ON league_messages FOR INSERT
  WITH CHECK (
    auth.uid() = user_id AND
    league_id IN (SELECT league_id FROM league_members WHERE user_id = auth.uid())
  );

ALTER PUBLICATION supabase_realtime ADD TABLE league_messages;

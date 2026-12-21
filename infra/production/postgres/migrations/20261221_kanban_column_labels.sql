ALTER TABLE workflow_states ADD COLUMN IF NOT EXISTS board_label text
  CHECK (char_length(board_label) BETWEEN 1 AND 80);

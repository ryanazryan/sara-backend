ALTER TABLE nlp_interpretations
  ADD COLUMN draftVersion INT UNSIGNED NOT NULL DEFAULT 1 AFTER state;
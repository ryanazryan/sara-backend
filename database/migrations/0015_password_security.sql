-- Existing JWTs without an authVersion claim are treated as version zero.
ALTER TABLE Pengguna
  ADD COLUMN authVersion INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN passwordChangedAt DATETIME(6) NULL;

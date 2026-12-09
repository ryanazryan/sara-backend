CREATE TABLE nlp_batch_interpretations (
  idBatch CHAR(36) NOT NULL,
  idPengguna INT UNSIGNED NOT NULL,
  state VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  draftsJson JSON NOT NULL,
  timeZone VARCHAR(80) NOT NULL,
  referenceAt DATETIME(6) NOT NULL,
  expiresAt DATETIME(6) NOT NULL,
  confirmedAt DATETIME(6) NULL,
  confirmedHash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  resultJson JSON NULL,

  PRIMARY KEY (idBatch),

  CONSTRAINT fk_nlp_batch_user
    FOREIGN KEY (idPengguna)
    REFERENCES Pengguna(idPengguna)
    ON DELETE CASCADE
    ON UPDATE RESTRICT,

  CONSTRAINT chk_nlp_batch_state
    CHECK (state IN ('PENDING', 'CONFIRMED')),

  CONSTRAINT chk_nlp_batch_drafts
    CHECK (
      JSON_TYPE(draftsJson) = 'ARRAY'
      AND JSON_LENGTH(draftsJson) BETWEEN 1 AND 10
    ),

  CONSTRAINT chk_nlp_batch_expiry
    CHECK (expiresAt > referenceAt),

  CONSTRAINT chk_nlp_batch_confirmation
    CHECK (
      (
        state = 'PENDING'
        AND confirmedAt IS NULL
        AND confirmedHash IS NULL
        AND resultJson IS NULL
      )
      OR
      (
        state = 'CONFIRMED'
        AND confirmedAt IS NOT NULL
        AND confirmedHash IS NOT NULL
        AND resultJson IS NOT NULL
      )
    ),

  INDEX idx_nlp_batch_owner_expiry
    (idPengguna, expiresAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Immutable per-user acknowledgement records. No fabricated legacy backfill.
CREATE TABLE user_legal_consents (
  idPengguna INT UNSIGNED NOT NULL,
  documentKind ENUM('TERMS','PRIVACY') NOT NULL,
  documentVersion VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  documentUrl VARCHAR(1024) NOT NULL,
  acceptedAt DATETIME(6) NOT NULL,
  PRIMARY KEY (idPengguna, documentKind, documentVersion),
  CONSTRAINT fk_user_legal_consents_user FOREIGN KEY (idPengguna)
    REFERENCES Pengguna(idPengguna) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

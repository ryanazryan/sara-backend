CREATE TABLE auth_sessions (
  idSession CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idPengguna INT UNSIGNED NOT NULL,
  authVersion INT UNSIGNED NOT NULL,
  deviceName VARCHAR(100) NULL,
  platform VARCHAR(16) NULL,
  createdAt DATETIME(6) NOT NULL,
  lastRefreshedAt DATETIME(6) NOT NULL,
  expiresAt DATETIME(6) NOT NULL,
  revokedAt DATETIME(6) NULL,
  PRIMARY KEY (idSession),
  INDEX idx_auth_sessions_owner (idPengguna, expiresAt, revokedAt),
  CONSTRAINT fk_auth_sessions_user FOREIGN KEY (idPengguna)
    REFERENCES Pengguna (idPengguna) ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT chk_auth_sessions_platform CHECK (platform IS NULL OR platform IN ('android','ios','web','other'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

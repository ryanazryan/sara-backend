CREATE TABLE auth_refresh_tokens (
  tokenHash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idSession CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  createdAt DATETIME(6) NOT NULL,
  consumedAt DATETIME(6) NULL,
  PRIMARY KEY (tokenHash),
  INDEX idx_auth_refresh_session (idSession),
  CONSTRAINT fk_auth_refresh_session FOREIGN KEY (idSession)
    REFERENCES auth_sessions (idSession) ON UPDATE RESTRICT ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

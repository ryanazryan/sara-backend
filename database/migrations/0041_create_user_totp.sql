-- One row per user; all factor mutations serialize via the parent user lock.
CREATE TABLE user_totp (
  idPengguna INT UNSIGNED NOT NULL,
  secretCipher VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  enabledAt DATETIME(6) NULL,
  setupExpiresAt DATETIME(6) NULL,
  setupVersion INT UNSIGNED NOT NULL,
  lastUsedStep BIGINT NOT NULL DEFAULT -1,
  recoveryHashes VARCHAR(1024) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '[]',
  challengeHash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  challengeExpiresAt DATETIME(6) NULL,
  challengeVersion INT UNSIGNED NULL,
  challengeDeviceName VARCHAR(100) NULL,
  challengePlatform ENUM('android','ios','web','other') NULL,
  failureCount INT UNSIGNED NOT NULL DEFAULT 0,
  failureWindowStart DATETIME(6) NULL,
  PRIMARY KEY (idPengguna),
  UNIQUE KEY uq_user_totp_challenge (challengeHash),
  CONSTRAINT fk_user_totp_user FOREIGN KEY (idPengguna) REFERENCES Pengguna(idPengguna) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

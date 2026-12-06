-- One outstanding password recovery challenge per verified user.
CREATE TABLE password_reset_challenges (
  idPengguna INT UNSIGNED NOT NULL PRIMARY KEY,
  codeHash CHAR(64) NOT NULL,
  expiresAt DATETIME(6) NOT NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  createdAt DATETIME(6) NOT NULL,
  resetTokenHash CHAR(64) NULL,
  resetTokenExpiresAt DATETIME(6) NULL,
  CONSTRAINT fk_password_reset_user FOREIGN KEY (idPengguna)
    REFERENCES Pengguna(idPengguna) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

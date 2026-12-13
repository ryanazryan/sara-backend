CREATE TABLE ai_conversation_v2_attachments (
  idAttachment CHAR(36) NOT NULL PRIMARY KEY,
  idPengguna INT UNSIGNED NOT NULL,
  sourceType VARCHAR(16) NOT NULL,
  extractedText TEXT NOT NULL,
  expiresAt DATETIME(6) NOT NULL,
  createdAt DATETIME(6) NOT NULL,
  CONSTRAINT fk_v2_attachment_owner FOREIGN KEY (idPengguna) REFERENCES Pengguna(idPengguna) ON DELETE CASCADE,
  INDEX idx_v2_attachment_owner_expiry (idPengguna, expiresAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

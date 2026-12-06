CREATE TABLE ai_conversations (
  idConversation CHAR(36) NOT NULL PRIMARY KEY,
  idPengguna INT UNSIGNED NOT NULL,
  title VARCHAR(100) NOT NULL,
  timeZone VARCHAR(80) NOT NULL,
  activeInterpretationId CHAR(36) NULL,
  createdAt DATETIME(6) NOT NULL,
  updatedAt DATETIME(6) NOT NULL,
  CONSTRAINT fk_ai_conversation_owner FOREIGN KEY (idPengguna) REFERENCES Pengguna(idPengguna) ON DELETE CASCADE,
  CONSTRAINT fk_ai_conversation_draft FOREIGN KEY (activeInterpretationId,idPengguna) REFERENCES nlp_interpretations(idInterpretation,idPengguna) ON DELETE CASCADE,
  INDEX idx_ai_conversation_owner (idPengguna, updatedAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE ai_conversation_turns (
  idTurn CHAR(36) NOT NULL PRIMARY KEY,
  idPengguna INT UNSIGNED NOT NULL,
  idConversation CHAR(36) NULL,
  clientTurnId CHAR(36) NOT NULL,
  action VARCHAR(16) NOT NULL,
  requestHash CHAR(64) NOT NULL,
  responseJson JSON NOT NULL,
  createdAt DATETIME(6) NOT NULL,
  CONSTRAINT fk_ai_turn_owner FOREIGN KEY (idPengguna) REFERENCES Pengguna(idPengguna) ON DELETE CASCADE,
  CONSTRAINT fk_ai_turn_conversation FOREIGN KEY (idConversation) REFERENCES ai_conversations(idConversation) ON DELETE CASCADE,
  CONSTRAINT chk_ai_turn_action CHECK (action IN ('message', 'confirm')),
  UNIQUE KEY uq_ai_turn_owner_client (idPengguna, clientTurnId),
  INDEX idx_ai_turn_conversation (idConversation, createdAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE ai_conversation_messages (
  idMessage BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  idConversation CHAR(36) NOT NULL,
  role VARCHAR(16) NOT NULL,
  contentJson JSON NOT NULL,
  createdAt DATETIME(6) NOT NULL,
  CONSTRAINT fk_ai_message_conversation FOREIGN KEY (idConversation) REFERENCES ai_conversations(idConversation) ON DELETE CASCADE,
  CONSTRAINT chk_ai_message_role CHECK (role IN ('USER','ASSISTANT')),
  INDEX idx_ai_message_thread (idConversation, idMessage)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

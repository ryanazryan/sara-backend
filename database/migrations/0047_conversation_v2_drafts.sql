CREATE TABLE ai_conversation_v2_drafts (
  idDraft CHAR(36) NOT NULL PRIMARY KEY,
  idConversation CHAR(36) NOT NULL,
  draftVersion INT UNSIGNED NOT NULL,
  itemsJson JSON NOT NULL,
  expiresAt DATETIME(6) NOT NULL,
  confirmedHash CHAR(64) NULL,
  savedJson JSON NULL,
  createdAt DATETIME(6) NOT NULL,
  CONSTRAINT fk_v2_draft_thread FOREIGN KEY (idConversation) REFERENCES ai_conversations(idConversation) ON DELETE CASCADE,
  UNIQUE KEY uq_v2_draft_version (idConversation, draftVersion)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

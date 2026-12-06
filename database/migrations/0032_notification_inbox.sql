CREATE TABLE notification_inbox (
  idInbox BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  idReminder INT UNSIGNED NOT NULL,
  reminderRevision INT UNSIGNED NOT NULL,
  triggerAt DATETIME NOT NULL,
  occurredAt DATETIME(6) NOT NULL,
  readAt DATETIME(6) NULL,
  CONSTRAINT fk_inbox_reminder FOREIGN KEY (idReminder) REFERENCES activity_reminders(idReminder) ON DELETE CASCADE,
  CONSTRAINT uq_inbox_reminder_revision UNIQUE (idReminder, reminderRevision),
  INDEX idx_inbox_event (occurredAt, idInbox)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

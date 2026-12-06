CREATE TRIGGER trg_reminder_inbox_due
AFTER UPDATE ON activity_reminders
FOR EACH ROW
INSERT INTO notification_inbox (idReminder, reminderRevision, triggerAt, occurredAt)
SELECT NEW.idReminder, NEW.revision, NEW.triggerAt, NEW.dueAt
WHERE OLD.status = 'PENDING' AND NEW.status = 'DUE' AND NEW.dueAt IS NOT NULL
ON DUPLICATE KEY UPDATE idInbox = notification_inbox.idInbox;

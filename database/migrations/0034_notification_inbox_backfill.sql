INSERT INTO notification_inbox (idReminder, reminderRevision, triggerAt, occurredAt)
SELECT r.idReminder, r.revision, r.triggerAt, r.dueAt
FROM activity_reminders r
WHERE r.status = 'DUE' AND r.dueAt IS NOT NULL
ON DUPLICATE KEY UPDATE idInbox = notification_inbox.idInbox;

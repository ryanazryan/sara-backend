-- Preserve historical inbox/delivery rows. Invalidate active reminders for already-terminal activities.
UPDATE activity_reminders r
JOIN Aktivitas a ON a.idAktivitas = r.idAktivitas
SET r.status = 'CANCELLED', r.revision = r.revision + 1, r.updatedAt = UTC_TIMESTAMP(6)
WHERE a.status IN ('DONE','CANCELLED') AND r.status IN ('PENDING','DUE');

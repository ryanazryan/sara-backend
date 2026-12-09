CREATE TABLE user_notification_preferences (
  idPengguna INT UNSIGNED NOT NULL,
  pushEnabled TINYINT(1) NOT NULL DEFAULT 1,
  activityRemindersEnabled TINYINT(1) NOT NULL DEFAULT 1,
  quietHoursEnabled TINYINT(1) NOT NULL DEFAULT 0,
  quietHoursStart TIME NOT NULL DEFAULT '22:00:00',
  quietHoursEnd TIME NOT NULL DEFAULT '07:00:00',
  timeZone VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NULL,
  createdAt DATETIME(6) NOT NULL,
  updatedAt DATETIME(6) NOT NULL,

  PRIMARY KEY (idPengguna),

  CONSTRAINT fk_notification_preferences_user
    FOREIGN KEY (idPengguna)
    REFERENCES Pengguna(idPengguna)
    ON DELETE CASCADE
    ON UPDATE RESTRICT,

  CONSTRAINT chk_notification_preferences_push
    CHECK (pushEnabled IN (0, 1)),

  CONSTRAINT chk_notification_preferences_reminders
    CHECK (activityRemindersEnabled IN (0, 1)),

  CONSTRAINT chk_notification_preferences_quiet
    CHECK (quietHoursEnabled IN (0, 1)),

  CONSTRAINT chk_notification_preferences_start
    CHECK (
      quietHoursStart BETWEEN '00:00:00' AND '23:59:00'
      AND SECOND(quietHoursStart) = 0
    ),

  CONSTRAINT chk_notification_preferences_end
    CHECK (
      quietHoursEnd BETWEEN '00:00:00' AND '23:59:00'
      AND SECOND(quietHoursEnd) = 0
    ),

  CONSTRAINT chk_notification_preferences_range
    CHECK (quietHoursStart <> quietHoursEnd),

  CONSTRAINT chk_notification_preferences_timezone
    CHECK (
      (timeZone IS NULL OR CHAR_LENGTH(timeZone) BETWEEN 3 AND 80)
      AND (quietHoursEnabled = 0 OR timeZone IS NOT NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

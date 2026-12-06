ALTER TABLE notification_devices
  ADD COLUMN idSession CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD INDEX idx_notification_devices_session (idSession),
  ADD CONSTRAINT fk_notification_devices_session FOREIGN KEY (idSession) REFERENCES auth_sessions(idSession) ON DELETE SET NULL;

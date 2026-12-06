UPDATE notification_devices SET active=0, fcmToken=NULL, tokenHash=NULL, notificationPermission='UNKNOWN', updatedAt=UTC_TIMESTAMP(6) WHERE idSession IS NULL;

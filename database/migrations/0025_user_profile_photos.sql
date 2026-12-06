CREATE TABLE user_profile_photos (
  idPengguna INT UNSIGNED NOT NULL,
  mimeType VARCHAR(32) NOT NULL,
  imageData MEDIUMBLOB NOT NULL,
  updatedAt DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT pk_user_profile_photos PRIMARY KEY (idPengguna),
  CONSTRAINT fk_user_profile_photos_user FOREIGN KEY (idPengguna)
    REFERENCES Pengguna (idPengguna) ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT chk_user_profile_photo_type CHECK (mimeType IN ('image/jpeg', 'image/png')),
  CONSTRAINT chk_user_profile_photo_size CHECK (OCTET_LENGTH(imageData) BETWEEN 1 AND 2097152)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cbt_web_sessions (
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  school_id VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role_name ENUM('student','admin','superadmin','handoff') NOT NULL,
  account_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  INDEX (school_id, role_name, account_id, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cbt_web_attempts (
  school_id VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  exam_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  account_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  deadline BIGINT UNSIGNED NOT NULL,
  questions JSON NOT NULL,
  draft JSON NULL,
  receipt JSON NULL,
  PRIMARY KEY (school_id, exam_key, account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cbt_web_rate (
  bucket CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  attempts INT UNSIGNED NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cbt_password_resets (
  school_id VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role_name ENUM('student','admin') NOT NULL,
  account_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, role_name, account_id),
  INDEX (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

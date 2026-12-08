CREATE TABLE IF NOT EXISTS cbt_import_schools (
  school_id VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  school_name VARCHAR(255) NOT NULL,
  captured_at DATETIME(3) NOT NULL,
  source_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  section_counts JSON NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cbt_import_records (
  school_id VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  section_name VARCHAR(50) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  row_number INT UNSIGNED NOT NULL,
  payload JSON NOT NULL,
  PRIMARY KEY (school_id, section_name, row_number),
  FOREIGN KEY (school_id) REFERENCES cbt_import_schools (school_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cbt_import_credentials (
  school_id VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role_name ENUM('student','admin','exam_token','superadmin') NOT NULL,
  account_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  password_hash VARCHAR(255) CHARACTER SET ascii NOT NULL,
  PRIMARY KEY (school_id, role_name, account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

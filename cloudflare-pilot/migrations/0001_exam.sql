CREATE TABLE exams (
  school_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  opens_at INTEGER NOT NULL,
  closes_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
  questions TEXT NOT NULL CHECK (json_valid(questions)),
  PRIMARY KEY (school_id, id),
  CHECK (opens_at < closes_at)
);

CREATE TABLE current_exams (
  school_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  FOREIGN KEY (school_id, exam_id) REFERENCES exams(school_id, id)
);

CREATE TABLE students (
  school_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  class_name TEXT NOT NULL,
  password_mac TEXT NOT NULL,
  PRIMARY KEY (school_id, exam_id, id),
  FOREIGN KEY (school_id, exam_id) REFERENCES exams(school_id, id)
);

CREATE TABLE sessions (
  school_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  started_at INTEGER,
  deadline_at INTEGER,
  draft TEXT,
  last_save_at INTEGER,
  submitted_at INTEGER,
  answers TEXT,
  submission_log TEXT,
  question_order TEXT,
  grading_details TEXT,
  receipt TEXT,
  PRIMARY KEY (school_id, exam_id, student_id),
  FOREIGN KEY (school_id, exam_id, student_id) REFERENCES students(school_id, exam_id, id)
);

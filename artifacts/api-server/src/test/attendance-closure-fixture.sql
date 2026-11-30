-- Disposable fixture only. Mirrors the columns/uniqueness used by the real
-- attendance and notification services; not a migration or full schema rehearsal.
CREATE TABLE schools(id int PRIMARY KEY,name text,status text,communication_defaults jsonb DEFAULT '{}');
CREATE TABLE app_users(id int PRIMARY KEY,status text,email text,phone text);
CREATE TABLE students(id int PRIMARY KEY,school_id int REFERENCES schools(id),user_id int,
  first_name text,last_name text,status text,class_name text,section text,
  created_at timestamptz,admission_date date);
CREATE TABLE employees(id int PRIMARY KEY,school_id int REFERENCES schools(id),user_id int,
  first_name text,last_name text,employment_status text,employee_type text,
  created_at timestamptz,date_employed date);
CREATE TABLE parents(id int PRIMARY KEY,school_id int REFERENCES schools(id),user_id int,
  status text,email text,phone text);
CREATE TABLE parent_student_relationships(parent_id int REFERENCES parents(id),
  student_id int REFERENCES students(id),status text);
CREATE TABLE school_memberships(user_id int REFERENCES app_users(id),school_id int,
  role text,status text);
CREATE TABLE school_classes(id int PRIMARY KEY,school_id int,name text,section text);
CREATE TABLE student_class_assignments(id serial PRIMARY KEY,school_id int,student_id int,
  school_class_id int,section text,status text,is_current boolean,created_at timestamptz,
  start_date date,end_date date);
CREATE TABLE academic_sessions(id int PRIMARY KEY,school_id int,name text,
  start_date date,end_date date,status text,is_current boolean);
CREATE TABLE academic_terms(id int PRIMARY KEY,school_id int,academic_session_id int,
  name text,start_date date,end_date date,status text,is_current boolean);
CREATE TABLE school_calendar_events(id serial PRIMARY KEY,school_id int,status text,
  category text,audience text[],start_date date,end_date date);
CREATE TABLE attendance_events(id serial PRIMARY KEY,school_id int NOT NULL REFERENCES schools(id),
  student_id int REFERENCES students(id),employee_id int REFERENCES employees(id),
  device_id int,nfc_card_id int,school_class_id int,section_snapshot text,
  identification_method text,event_type text,result text,attendance_status text,
  event_date date,occurred_at timestamptz,reason text,actor_user_id int,
  dedupe_key text NOT NULL,created_at timestamptz DEFAULT now(),
  CHECK (((student_id IS NOT NULL)::int+(employee_id IS NOT NULL)::int)=1),
  UNIQUE(school_id,dedupe_key));
CREATE TABLE attendance_corrections(id serial PRIMARY KEY,school_id int,
  attendance_event_id int REFERENCES attendance_events(id),original_value jsonb,
  corrected_value jsonb,reason text,actor_user_id int,created_at timestamptz DEFAULT now());
CREATE TABLE attendance_discrepancies(id serial PRIMARY KEY,school_id int,student_id int,
  attendance_event_id int REFERENCES attendance_events(id),discrepancy_type text,
  status text,details jsonb,resolved_at timestamptz);
CREATE TABLE audit_logs(id serial PRIMARY KEY,"user" text,role text,school_id int,
  actor_user_id int,clerk_user_id text,action text,module text,record_id int,
  event_type text,result text,metadata jsonb,"timestamp" timestamptz DEFAULT now());
CREATE TABLE communication_notifications(id serial PRIMARY KEY,
  recipient_user_id int REFERENCES app_users(id),school_id int REFERENCES schools(id),
  subject_student_id int,subject_class_id int,category text,event_key text,subject text,
  body text,link text,created_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX notification_school_event_recipient_fixture ON communication_notifications
  (school_id,event_key,recipient_user_id) WHERE school_id IS NOT NULL AND event_key IS NOT NULL;
CREATE UNIQUE INDEX notification_global_event_recipient_fixture ON communication_notifications
  (event_key,recipient_user_id) WHERE school_id IS NULL AND event_key IS NOT NULL;
CREATE TABLE communication_deliveries(id serial PRIMARY KEY,
  notification_id int REFERENCES communication_notifications(id),channel text,status text,
  attempts int NOT NULL DEFAULT 0,next_attempt_at timestamptz DEFAULT now(),
  provider_message_id text,provider_name text,provider_acknowledged_at timestamptz,
  sent_at timestamptz,delivered_at timestamptz,failed_at timestamptz,last_attempt_at timestamptz,
  error_code text,last_error text,created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),UNIQUE(notification_id,channel));
CREATE TABLE communication_preferences(user_id int,school_id int,category text,channel text,enabled boolean);

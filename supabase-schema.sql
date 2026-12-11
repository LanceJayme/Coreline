CREATE TABLE IF NOT EXISTS public.coreline_app_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.employees (
  employee_id text PRIMARY KEY,
  id text NOT NULL UNIQUE,
  name text NOT NULL,
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  birthday date,
  address text NOT NULL DEFAULT '',
  sss_number text NOT NULL DEFAULT '',
  phil_health_number text NOT NULL DEFAULT '',
  pag_ibig_number text NOT NULL DEFAULT '',
  tin_number text NOT NULL DEFAULT '',
  position text NOT NULL DEFAULT '',
  department text NOT NULL DEFAULT '',
  manager text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'Active',
  date_hired date,
  emergency_contact text NOT NULL DEFAULT '',
  document text NOT NULL DEFAULT '',
  created_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('HR', 'Employee')),
  employee_id text REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  password_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS public.attendance (
  id text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  date date NOT NULL,
  shift text NOT NULL DEFAULT '',
  time_in text NOT NULL DEFAULT '',
  time_out text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  UNIQUE (employee_id, date)
);

CREATE TABLE IF NOT EXISTS public.leave_requests (
  id text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  employee_name text NOT NULL DEFAULT '',
  type text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'Pending',
  reviewed_by text NOT NULL DEFAULT '',
  reviewed_at timestamptz,
  approved_at timestamptz,
  created_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.leave_balances (
  employee_id text PRIMARY KEY REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  vacation integer NOT NULL DEFAULT 0,
  sick integer NOT NULL DEFAULT 0,
  emergency integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.personnel_files (
  id text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  employee_name text NOT NULL,
  category text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size integer NOT NULL CHECK (size >= 0),
  status text NOT NULL,
  uploaded_at timestamptz NOT NULL,
  uploaded_by text NOT NULL,
  uploaded_by_id text,
  reviewed_at timestamptz,
  reviewed_by text NOT NULL DEFAULT '',
  reviewed_by_id text,
  review_note text NOT NULL DEFAULT '',
  storage_name text NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS public.urgent_messages (
  id text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  employee_name text NOT NULL DEFAULT '',
  subject text NOT NULL,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'Unread',
  reply text NOT NULL DEFAULT '',
  replied_by text NOT NULL DEFAULT '',
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS employees_department_idx ON public.employees(department);
CREATE INDEX IF NOT EXISTS attendance_employee_date_idx ON public.attendance(employee_id, date DESC);
CREATE INDEX IF NOT EXISTS leave_requests_employee_status_idx ON public.leave_requests(employee_id, status);
CREATE INDEX IF NOT EXISTS personnel_files_employee_uploaded_idx ON public.personnel_files(employee_id, uploaded_at DESC);
CREATE INDEX IF NOT EXISTS urgent_messages_created_idx ON public.urgent_messages(created_at DESC);

ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.personnel_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.urgent_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coreline_app_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.employees, public.users, public.attendance, public.leave_requests,
  public.leave_balances, public.personnel_files, public.urgent_messages FROM anon, authenticated;
GRANT ALL ON TABLE public.employees, public.users, public.attendance, public.leave_requests,
  public.leave_balances, public.personnel_files, public.urgent_messages TO service_role;
REVOKE ALL ON TABLE public.coreline_app_state FROM anon, authenticated;
GRANT ALL ON TABLE public.coreline_app_state TO service_role;

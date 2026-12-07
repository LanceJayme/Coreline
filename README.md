# Coreline HRIS

A local web-based Human Resource Information System with employee records, attendance monitoring, leave management, role-based access, and report summaries.

See [Coreline HRIS Feature Guide.docx](./Coreline%20HRIS%20Feature%20Guide.docx) for step-by-step instructions for each feature. See [HRIS_FAQ_and_System_Guide.docx](./HRIS_FAQ_and_System_Guide.docx) for frequently asked questions, current system behavior and limitations, and recommended steps before production use. The original [KLDHJ HRIS System Setup and Run Guide.docx](./KLDHJ%20HRIS%20System%20Setup%20and%20Run%20Guide.docx) covers installing and starting the local app.

The dashboard includes clickable summary cards, today's recorded attendance details, recent activity, and leave requests. Its notification bell lists recent attendance, leave, employee, and File 201 updates; selecting one opens the related section and applies a relevant filter. Read/unread status is saved separately for each signed-in user in that browser. Employee records can be searched and filtered by department and status; attendance by date range and employee; leave requests by status with reviewer history; and reports by date range and department.

The Settings page lets each user choose a light or dark appearance saved in their browser, and change their password after verifying the current password. HR can reset an employee's password from the **Reset password** action in the Employees list; share the replacement securely and have the employee change it in Settings after signing in.

The login page's **Forgot password?** link explains how to request a reset: employees should contact HR, while HR users should contact the system administrator. Password resets are handled by an authorized person; the app does not send automated email reset links.

The personnel records page appears as **Employee Records** for HR and **My Records** for employees. HR first sees a searchable employee directory; opening a record shows personal details, contact and emergency information, SSS/PhilHealth/Pag-IBIG/TIN fields, employment details, categorized documents, leave balances/history, and attendance history. In an employee record, HR edits personal information, government IDs, and employment information separately. Employees can edit and save their own birthday, email, phone, address, emergency contact, and government ID numbers; their name and employment details remain HR-managed. Employees can also submit documents for HR review. The current document types are **Contracts, Resume, Valid ID, Transcript of Records, Birth Certificate, Diploma, and Company ID**. Existing documents from older categories remain visible but cannot be newly uploaded. Overtime is not yet tracked. HR can preview uploaded documents in the review window without downloading them. Files are stored outside the public web folder in `private-data/personnel-files`; the API only allows HR and the matching employee to access them. Keep this local prototype on a trusted machine and use test documents until production-grade storage, backups, and security controls are in place.

The entry page opens on the employee time clock. Employees can choose Clock in or Clock out and verify with their employee ID and password. HR can create employee login accounts while adding staff, or provision accounts for existing staff from the Edit employee form. An employee's Employee ID is also their login ID for the HRIS, so they use the same ID and password to clock in and sign in. The entry page lets users switch between the time clock and staff sign-in.

HR sets an initial password of at least 8 characters and shares it securely with the employee. Passwords are stored as salted scrypt hashes. Existing saved demo passwords are upgraded to hashes the next time the server starts.

## Supabase setup and migration

Coreline can continue using local JSON storage, or use Supabase for its saved application state and private personnel-document storage.

1. Stop the Coreline server. Keep a backup of `data.json` and `private-data` in a secure location.
2. Install the server dependencies with `npm.cmd install`.
3. Use your existing `.env` (or copy `.env.example` to create one). Set `DATABASE_URL` to the PostgreSQL connection string from **Supabase → Connect → Session pooler**, `SUPABASE_URL` to the project URL, and `SUPABASE_SERVICE_ROLE_KEY` to the server-side service-role key from Supabase. Download the database CA certificate from **Supabase → Database → Settings → SSL Configuration** and save it as `.certs/prod-ca-2021.crt`; Coreline uses that path by default, or you can set `SUPABASE_DB_CA_CERT` to a different local path. Never send these values or the certificate in chat, add `.env` or `.certs` to Git, or put the service-role key in browser code.
4. For a new Supabase project, run `npm.cmd run migrate:supabase`. This copies HRIS data into separate relational tables, creates a private `coreline-personnel` Storage bucket, and leaves the local source files unchanged. The migration stops if destination data already exists.
5. If the project was already migrated into the single `coreline_app_state` row, run `npm.cmd run migrate:relational`. It creates and fills the relational tables from that existing row without removing it; the row remains as a backup.
6. Start Coreline with `npm.cmd start`. When `DATABASE_URL` is configured, the app reads and writes the relational tables; it does not silently fall back to `data.json` if the database is unavailable.

PostgreSQL tables are `employees`, `users`, `attendance`, `leave_requests`, `leave_balances`, and `personnel_files`; document contents are in the private Storage bucket. The earlier `coreline_app_state` JSON row is retained as a migration backup. Coreline currently keeps an in-memory copy and writes table snapshots transactionally, so run only one server instance. The server-side service-role key bypasses Supabase RLS, so access must continue through Coreline's authenticated API. Do not expose the key or the database directly to browsers. Review Supabase access, backup, retention, and privacy settings before migrating real employee records.

## Vercel demo deployment

The project builds the frontend into a separate static `dist` directory for Vercel and uses a Vercel function entry point for API routes. This deployment path is for demos with sample data only; it is not approved for real employee records or concurrent use. Each warm function instance caches relational data for up to five seconds and shares an in-progress load between simultaneous requests; cold starts still read the database. Writes still replace full table snapshots, so concurrent requests or multiple function instances can overwrite changes. Login tokens are signed and expire after eight hours; logging out removes the token from that browser but cannot revoke a copied token before expiry.

1. Deploy this project to Vercel with the project root set to this folder. Vercel installs the dependencies from `package.json`. Document uploads are limited to 4 MB on Vercel to stay below the function request-size limit.
2. In **Project Settings → Environment Variables**, configure `DATABASE_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` with the same server-side Supabase values used by local development. Use the Supabase session pooler for `DATABASE_URL`.
3. Add `SUPABASE_DB_CA_CERT_CONTENT` with the PEM contents of the Supabase database CA certificate. Keep the certificate text in this Vercel environment variable; do not commit it.
4. Add `VERCEL_SESSION_SECRET` as a randomly generated secret with at least 32 characters. You can generate one locally with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`; enter it directly in Vercel and do not share it. Do not reuse a database password or Supabase key.
5. Redeploy after setting environment variables. Test only with sample accounts and non-sensitive documents.

Do not use the Vercel demo for real HR operations. A production deployment needs per-record transactional database operations, durable/revocable sessions, and production-grade security and operational controls.

## Run

```powershell
npm.cmd start
```

Open http://localhost:3000.

## Demo accounts

| Role | Username | Password |
|---|---|---|
| HR | `hr` | `hr123` |
| Employee ID (clock and system login) | `EMP-001` | `emp123` |

When Supabase is not configured, HR records and personnel-file metadata are stored locally in `data.json`; uploaded file contents are stored in `private-data/personnel-files`. Supabase mode requires the configured server-only credentials and the `pg` and `dotenv` packages.

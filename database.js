const { Pool } = require("pg");
const { getDatabaseConnectionOptions } = require("./database-ssl");

const pool = process.env.DATABASE_URL
  ? new Pool({
      ...getDatabaseConnectionOptions(process.env.DATABASE_URL),
      max: process.env.VERCEL === "1" ? 1 : 5
    })
  : null;

let writeQueue = Promise.resolve();

function empty(value) {
  return value ?? "";
}

function timestamp(value) {
  return value instanceof Date ? value.toISOString() : empty(value);
}

function dateOnly(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value ? String(value).slice(0, 10) : "";
}

async function loadRelationalState(client) {
  const users = await client.query("SELECT id, username, name, role, employee_id, password_hash FROM public.users ORDER BY id");
  const employees = await client.query(`SELECT id, employee_id, name, email, phone, birthday, address, sss_number,
    phil_health_number, pag_ibig_number, tin_number, position, department, manager, status,
    date_hired, emergency_contact, document, created_at FROM public.employees ORDER BY employee_id`);
  const attendance = await client.query(`SELECT id, employee_id, date, shift, time_in, time_out, status, notes
    FROM public.attendance ORDER BY date, id`);
  const leaves = await client.query(`SELECT id, employee_id, employee_name, type, start_date, end_date, reason, status,
    reviewed_by, reviewed_at, approved_at, created_at FROM public.leave_requests ORDER BY id`);
  const leaveBalances = await client.query("SELECT employee_id, vacation, sick, emergency FROM public.leave_balances ORDER BY employee_id");
  const personnelFiles = await client.query(`SELECT id, employee_id, employee_name, category, file_name, mime_type, size, status,
    uploaded_at, uploaded_by, uploaded_by_id, reviewed_at, reviewed_by, reviewed_by_id,
    review_note, storage_name FROM public.personnel_files ORDER BY uploaded_at DESC`);
  let urgentMessages;
  try {
    urgentMessages = await client.query(`SELECT id, employee_id, employee_name, subject, message, status,
      reply, replied_by, replied_at, created_at FROM public.urgent_messages ORDER BY created_at DESC`);
  } catch (error) {
    if (error.code !== "42P01") throw error;
    urgentMessages = { rows: [] };
  }

  if (!employees.rowCount) {
    throw new Error("Supabase relational tables are empty. Run `npm.cmd run migrate:relational` first.");
  }

  return {
    users: users.rows.map(row => ({
      id: row.id, username: row.username, name: row.name, role: row.role,
      employeeId: empty(row.employee_id), passwordHash: row.password_hash
    })),
    employees: employees.rows.map(row => ({
      id: row.id, employeeId: row.employee_id, name: row.name, email: empty(row.email),
      phone: empty(row.phone), birthday: dateOnly(row.birthday), address: empty(row.address),
      sssNumber: empty(row.sss_number), philHealthNumber: empty(row.phil_health_number),
      pagIbigNumber: empty(row.pag_ibig_number), tinNumber: empty(row.tin_number),
      position: empty(row.position), department: empty(row.department), manager: empty(row.manager),
      status: empty(row.status), dateHired: dateOnly(row.date_hired),
      emergencyContact: empty(row.emergency_contact), document: empty(row.document),
      createdAt: timestamp(row.created_at)
    })),
    attendance: attendance.rows.map(row => ({
      id: row.id, employeeId: row.employee_id, date: dateOnly(row.date),
      shift: empty(row.shift), timeIn: empty(row.time_in), timeOut: empty(row.time_out),
      status: empty(row.status), notes: empty(row.notes)
    })),
    leaves: leaves.rows.map(row => ({
      id: row.id, employeeId: row.employee_id, employeeName: empty(row.employee_name),
      type: row.type, startDate: dateOnly(row.start_date), endDate: dateOnly(row.end_date),
      reason: empty(row.reason), status: row.status, reviewedBy: empty(row.reviewed_by),
      reviewedAt: timestamp(row.reviewed_at), approvedAt: timestamp(row.approved_at),
      createdAt: timestamp(row.created_at)
    })),
    leaveBalances: leaveBalances.rows.map(row => ({
      employeeId: row.employee_id, vacation: row.vacation, sick: row.sick, emergency: row.emergency
    })),
    personnelFiles: personnelFiles.rows.map(row => ({
      id: row.id, employeeId: row.employee_id, employeeName: row.employee_name,
      category: row.category, fileName: row.file_name, mimeType: row.mime_type, size: row.size,
      status: row.status, uploadedAt: timestamp(row.uploaded_at), uploadedBy: row.uploaded_by,
      uploadedById: row.uploaded_by_id, reviewedAt: timestamp(row.reviewed_at),
      reviewedBy: row.reviewed_by, reviewedById: row.reviewed_by_id,
      reviewNote: empty(row.review_note), storageName: row.storage_name
    })),
    messages: urgentMessages.rows.map(row => ({
      id: row.id, employeeId: row.employee_id, employeeName: row.employee_name,
      subject: row.subject, message: row.message, status: row.status,
      reply: empty(row.reply), repliedBy: empty(row.replied_by),
      repliedAt: timestamp(row.replied_at), createdAt: timestamp(row.created_at)
    }))
  };
}

async function insertRelationalState(client, state) {
  for (const row of state.employees) {
    await client.query(
      `INSERT INTO public.employees
       (id, employee_id, name, email, phone, birthday, address, sss_number, phil_health_number,
        pag_ibig_number, tin_number, position, department, manager, status, date_hired,
        emergency_contact, document, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [row.id, row.employeeId, row.name, row.email || "", row.phone || "", row.birthday || null,
        row.address || "", row.sssNumber || "", row.philHealthNumber || "", row.pagIbigNumber || "",
        row.tinNumber || "", row.position || "", row.department || "", row.manager || "",
        row.status || "", row.dateHired || null, row.emergencyContact || "", row.document || "",
        row.createdAt || null]
    );
  }
  for (const row of state.users) {
    await client.query(
      `INSERT INTO public.users (id, username, name, role, employee_id, password_hash)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [row.id, row.username, row.name, row.role, row.employeeId || null, row.passwordHash]
    );
  }
  for (const row of state.attendance) {
    await client.query(
      `INSERT INTO public.attendance (id, employee_id, date, shift, time_in, time_out, status, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [row.id, row.employeeId, row.date, row.shift || "", row.timeIn || "", row.timeOut || "",
        row.status || "", row.notes || ""]
    );
  }
  for (const row of state.leaves) {
    await client.query(
      `INSERT INTO public.leave_requests
       (id, employee_id, employee_name, type, start_date, end_date, reason, status, reviewed_by,
        reviewed_at, approved_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [row.id, row.employeeId, row.employeeName || "", row.type, row.startDate, row.endDate,
        row.reason || "", row.status, row.reviewedBy || "", row.reviewedAt || null,
        row.approvedAt || null, row.createdAt || null]
    );
  }
  for (const row of state.leaveBalances) {
    await client.query(
      `INSERT INTO public.leave_balances (employee_id, vacation, sick, emergency)
       VALUES ($1,$2,$3,$4)`,
      [row.employeeId, row.vacation, row.sick, row.emergency]
    );
  }
  for (const row of state.personnelFiles) {
    await client.query(
      `INSERT INTO public.personnel_files
       (id, employee_id, employee_name, category, file_name, mime_type, size, status, uploaded_at,
        uploaded_by, uploaded_by_id, reviewed_at, reviewed_by, reviewed_by_id, review_note, storage_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [row.id, row.employeeId, row.employeeName, row.category, row.fileName, row.mimeType, row.size,
        row.status, row.uploadedAt, row.uploadedBy, row.uploadedById || null, row.reviewedAt || null,
        row.reviewedBy || "", row.reviewedById || null, row.reviewNote || "", row.storageName]
    );
  }
  for (const row of state.messages || []) {
    await client.query(
      `INSERT INTO public.urgent_messages
       (id, employee_id, employee_name, subject, message, status, reply, replied_by, replied_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [row.id, row.employeeId, row.employeeName || "", row.subject, row.message, row.status || "Unread",
        row.reply || "", row.repliedBy || "", row.repliedAt || null, row.createdAt || null]
    );
  }
}

async function replaceRelationalState(client, state) {
  await client.query("DELETE FROM public.attendance");
  await client.query("DELETE FROM public.leave_requests");
  await client.query("DELETE FROM public.leave_balances");
  await client.query("DELETE FROM public.personnel_files");
  try {
    await client.query("DELETE FROM public.urgent_messages");
  } catch (error) {
    if (error.code !== "42P01") throw error;
  }
  await client.query("DELETE FROM public.users");
  await client.query("DELETE FROM public.employees");
  await insertRelationalState(client, state);
}

async function loadData() {
  if (!pool) throw new Error("DATABASE_URL is not configured.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const state = await loadRelationalState(client);
    await client.query("COMMIT");
    return state;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function saveData(state) {
  if (!pool) throw new Error("DATABASE_URL is not configured.");
  const snapshot = JSON.parse(JSON.stringify(state));
  const write = writeQueue.then(async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await replaceRelationalState(client, snapshot);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  writeQueue = write.catch(() => {});
  return write;
}

module.exports = { pool, loadData, saveData, insertRelationalState, loadRelationalState };

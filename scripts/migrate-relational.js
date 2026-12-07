require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
const { getDatabaseConnectionOptions } = require("../database-ssl");
const { insertRelationalState } = require("../database");

const ROOT = path.join(__dirname, "..");
const SCHEMA_FILE = path.join(ROOT, "supabase-schema.sql");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is missing from the local .env file.");
  const client = new Client(getDatabaseConnectionOptions(process.env.DATABASE_URL));
  try {
    await client.connect();
    await client.query(fs.readFileSync(SCHEMA_FILE, "utf8"));

    const source = await client.query("SELECT state FROM public.coreline_app_state WHERE id = 1");
    if (!source.rowCount) throw new Error("The existing Coreline JSON state was not found; no records were migrated.");
    const counts = await client.query(`
      SELECT
        (SELECT count(*) FROM public.employees)::int AS employees,
        (SELECT count(*) FROM public.users)::int AS users,
        (SELECT count(*) FROM public.attendance)::int AS attendance,
        (SELECT count(*) FROM public.leave_requests)::int AS leave_requests,
        (SELECT count(*) FROM public.leave_balances)::int AS leave_balances,
        (SELECT count(*) FROM public.personnel_files)::int AS personnel_files
    `);
    if (Object.values(counts.rows[0]).some(count => count !== 0)) {
      throw new Error("Relational Coreline tables already contain data. Migration stopped without changing records.");
    }

    await client.query("BEGIN");
    try {
      await insertRelationalState(client, source.rows[0].state);
      const verified = await client.query(`
        SELECT
          (SELECT count(*) FROM public.employees)::int AS employees,
          (SELECT count(*) FROM public.users)::int AS users,
          (SELECT count(*) FROM public.attendance)::int AS attendance,
          (SELECT count(*) FROM public.leave_requests)::int AS leave_requests,
          (SELECT count(*) FROM public.leave_balances)::int AS leave_balances,
          (SELECT count(*) FROM public.personnel_files)::int AS personnel_files
      `);
      const state = source.rows[0].state;
      const expected = {
        employees: state.employees.length,
        users: state.users.length,
        attendance: state.attendance.length,
        leave_requests: state.leaves.length,
        leave_balances: state.leaveBalances.length,
        personnel_files: state.personnelFiles.length
      };
      for (const [table, count] of Object.entries(expected)) {
        if (verified.rows[0][table] !== count) throw new Error(`Count verification failed for ${table}.`);
      }
      await client.query("COMMIT");
      console.log("Relational migration complete:");
      for (const [table, count] of Object.entries(expected)) console.log(`  ${table}: ${count}`);
      console.log("The original coreline_app_state row was retained as a backup.");
      console.log("Personnel document objects remain in the private Supabase Storage bucket.");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch(error => {
  console.error(`Relational migration failed: ${error.message}`);
  process.exitCode = 1;
});

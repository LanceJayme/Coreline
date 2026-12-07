require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
const { getDatabaseConnectionOptions } = require("../database-ssl");
const { insertRelationalState } = require("../database");

const ROOT = path.join(__dirname, "..");
const DATA_FILE = path.join(ROOT, "data.json");
const PERSONNEL_FILE_DIR = path.join(ROOT, "private-data", "personnel-files");
const BUCKET = "coreline-personnel";
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const allowedTypes = new Set(["application/pdf", "image/jpeg", "image/png"]);

function matchesFileType(buffer, mimeType) {
  if (mimeType === "application/pdf") return buffer.subarray(0, 5).toString() === "%PDF-";
  if (mimeType === "image/jpeg") return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mimeType === "image/png") {
    return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  return false;
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing from the local .env file.`);
  return value;
}

function storageObjectUrl(baseUrl, storageName) {
  const encodedName = storageName.split("/").map(encodeURIComponent).join("/");
  return `${baseUrl.replace(/\/+$/, "")}/storage/v1/object/${BUCKET}/${encodedName}`;
}

async function storageFetch(baseUrl, key, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(options.headers || {})
    }
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Supabase Storage request failed (${response.status}): ${body.slice(0, 300)}`);
  }
  return response;
}

async function ensurePrivateBucket(baseUrl, key) {
  const bucketUrl = `${baseUrl.replace(/\/+$/, "")}/storage/v1/bucket/${BUCKET}`;
  const check = await fetch(bucketUrl, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (check.ok) {
    const bucket = await check.json();
    if (bucket.public) throw new Error(`The "${BUCKET}" bucket already exists and is public. Make it private before migrating.`);
    return;
  }
  const checkBody = await check.text();
  let missingBucket = check.status === 404;
  if (!missingBucket && check.status === 400) {
    try { missingBucket = JSON.parse(checkBody).code === "NoSuchBucket"; } catch {}
  }
  if (!missingBucket) throw new Error(`Unable to check the private Storage bucket (${check.status}): ${checkBody.slice(0, 300)}`);

  const created = await fetch(`${baseUrl.replace(/\/+$/, "")}/storage/v1/bucket`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      id: BUCKET,
      name: BUCKET,
      public: false,
      file_size_limit: MAX_FILE_SIZE,
      allowed_mime_types: [...allowedTypes]
    })
  });
  if (!created.ok && created.status !== 409) {
    throw new Error(`Unable to create the private Storage bucket (${created.status}).`);
  }
}

async function main() {
  const connectionString = requiredEnv("DATABASE_URL");
  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  let projectUrl;
  try { projectUrl = new URL(supabaseUrl); } catch {
    throw new Error("SUPABASE_URL must be a valid HTTPS project URL.");
  }
  if (projectUrl.protocol !== "https:") throw new Error("SUPABASE_URL must use HTTPS.");
  if (!fs.existsSync(DATA_FILE)) throw new Error("data.json was not found. Run this from the Coreline project.");

  const state = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  for (const key of ["users", "employees", "attendance", "leaves", "leaveBalances", "personnelFiles"]) {
    if (!Array.isArray(state[key])) throw new Error(`data.json is missing the ${key} list.`);
  }
  const files = state.personnelFiles.map(file => {
    const localStorageName = String(file.storageName || "");
    if (!localStorageName || path.basename(localStorageName) !== localStorageName || localStorageName.includes("..")) {
      throw new Error("A personnel document has an invalid storage name; migration stopped.");
    }
    if (!allowedTypes.has(file.mimeType)) throw new Error(`A personnel document has an unsupported file type; migration stopped.`);
    const filePath = path.join(PERSONNEL_FILE_DIR, localStorageName);
    if (!fs.existsSync(filePath)) throw new Error(`A personnel document is missing locally (${localStorageName}); migration stopped.`);
    const buffer = fs.readFileSync(filePath);
    if (buffer.length > MAX_FILE_SIZE) throw new Error(`A personnel document exceeds the 5 MB limit (${localStorageName}).`);
    if (!matchesFileType(buffer, file.mimeType)) throw new Error(`A personnel document does not match its recorded file type (${localStorageName}).`);
    file.storageName = `initial-import/${localStorageName}`;
    return { file, storageName: file.storageName, filePath, buffer };
  });

  const client = new Client(getDatabaseConnectionOptions(connectionString));
  const uploaded = [];
  try {
    await client.connect();
    await client.query(fs.readFileSync(path.join(ROOT, "supabase-schema.sql"), "utf8"));
    const existing = await client.query("SELECT 1 FROM public.coreline_app_state WHERE id = 1");
    if (existing.rowCount) throw new Error("Supabase already contains Coreline data. Migration stopped to avoid overwriting it.");
    const relationalCounts = await client.query(`
      SELECT
        (SELECT count(*) FROM public.employees)::int AS employees,
        (SELECT count(*) FROM public.users)::int AS users,
        (SELECT count(*) FROM public.attendance)::int AS attendance,
        (SELECT count(*) FROM public.leave_requests)::int AS leave_requests,
        (SELECT count(*) FROM public.leave_balances)::int AS leave_balances,
        (SELECT count(*) FROM public.personnel_files)::int AS personnel_files
    `);
    if (Object.values(relationalCounts.rows[0]).some(count => count !== 0)) {
      throw new Error("Relational Coreline tables already contain data. Migration stopped to avoid overwriting it.");
    }

    await ensurePrivateBucket(supabaseUrl, serviceRoleKey);
    for (const { file, storageName, buffer } of files) {
      await storageFetch(
        supabaseUrl,
        serviceRoleKey,
        storageObjectUrl(supabaseUrl, storageName),
        {
          method: "POST",
          headers: {
            "Content-Type": file.mimeType,
            "Content-Length": String(buffer.length),
            "x-upsert": "false"
          },
          body: buffer
        }
      );
      uploaded.push(storageName);
    }

    await client.query("BEGIN");
    try {
      await insertRelationalState(client, state);
      await client.query("INSERT INTO public.coreline_app_state (id, state) VALUES (1, $1::jsonb)", [JSON.stringify(state)]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    console.log(`Migration complete: ${state.employees.length} employees, ${state.attendance.length} attendance records, ${state.leaves.length} leave requests, and ${files.length} private documents.`);
    console.log("Normalized tables and the coreline_app_state backup were created. Local files were left unchanged.");
  } catch (error) {
    for (const storageName of uploaded) {
      try {
        await storageFetch(
          supabaseUrl,
          serviceRoleKey,
          storageObjectUrl(supabaseUrl, storageName),
          { method: "DELETE" }
        );
      } catch {
        console.error(`Cleanup was unsuccessful for migrated file ${storageName}. Check the private Supabase bucket.`);
      }
    }
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch(error => {
  console.error(`Supabase migration failed: ${error.message}`);
  process.exitCode = 1;
});

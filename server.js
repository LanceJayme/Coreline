require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pool, loadData: loadDatabaseData, saveData: saveDatabaseData } = require("./database");

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_FILE = path.join(__dirname, "data.json");
const PERSONNEL_FILE_DIR = path.join(__dirname, "private-data", "personnel-files");
const isVercel = process.env.VERCEL === "1";
const MAX_PERSONNEL_FILE_SIZE = (isVercel ? 4 : 5) * 1024 * 1024;
const PERSONNEL_FILE_TYPES = {
  ".pdf": { mimeType: "application/pdf", signature: buffer => buffer.subarray(0, 5).toString() === "%PDF-" },
  ".jpg": { mimeType: "image/jpeg", signature: buffer => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff },
  ".jpeg": { mimeType: "image/jpeg", signature: buffer => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff },
  ".png": { mimeType: "image/png", signature: buffer => buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }
};
const PERSONNEL_FILE_CATEGORIES = [
  "Contracts",
  "Resume",
  "Valid ID",
  "Transcript of Records",
  "Birth Certificate",
  "Diploma",
  "Company ID",
];
const sessions = new Map();
const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;

const defaultData = {
  users: [
    { id: "USR-001", username: "hr", password: "hr123", name: "HR Administrator", role: "HR" },
    { id: "USR-003", username: "employee", password: "emp123", name: "Honey Marie Canque", role: "Employee", employeeId: "EMP-001" }
  ],
  employees: [
    { id: "EMP-001", employeeId: "EMP-001", name: "Honey Marie Canque", email: "honey.canque@example.com", phone: "0917-000-0001", position: "Sales Associate", department: "Store Operations", status: "Active", dateHired: "2024-01-15", emergencyContact: "Maria Canque - 0917-000-0011", document: "Employment contract" },
    { id: "EMP-002", employeeId: "EMP-002", name: "Kyla Bohol", email: "kyla.bohol@example.com", phone: "0917-000-0002", position: "HR Assistant", department: "Human Resources", status: "Active", dateHired: "2023-08-10", emergencyContact: "Ana Bohol - 0917-000-0012", document: "Government records" },
    { id: "EMP-003", employeeId: "EMP-003", name: "John Lois Miano", email: "john.miano@example.com", phone: "0917-000-0003", position: "Inventory Clerk", department: "Operations", status: "Active", dateHired: "2025-02-01", emergencyContact: "Rosa Miano - 0917-000-0013", document: "Employment contract" }
  ],
  attendance: [
    { id: "ATT-001", employeeId: "EMP-001", date: "2026-11-26", shift: "Morning", timeIn: "08:02", timeOut: "17:00", status: "Late", notes: "10-minute late" },
    { id: "ATT-002", employeeId: "EMP-002", date: "2026-11-26", shift: "Morning", timeIn: "07:55", timeOut: "17:05", status: "Present", notes: "" },
    { id: "ATT-003", employeeId: "EMP-003", date: "2026-11-25", shift: "Morning", timeIn: "08:00", timeOut: "16:30", status: "Undertime", notes: "Left 30 minutes early" }
  ],
  leaves: [
    { id: "LEV-001", employeeId: "EMP-001", employeeName: "Honey Marie Canque", type: "Vacation", startDate: "2026-12-01", endDate: "2026-12-02", reason: "Personal travel", status: "Pending", reviewedBy: "", approvedAt: "" }
  ],
  leaveBalances: [
    { employeeId: "EMP-001", vacation: 10, sick: 8, emergency: 3 },
    { employeeId: "EMP-002", vacation: 12, sick: 10, emergency: 5 },
    { employeeId: "EMP-003", vacation: 11, sick: 9, emergency: 4 }
  ],
  messages: []
};

function loadLocalData() {
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(defaultData, null, 2));
  }
  const savedData = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  let migrated = false;
  if (!Array.isArray(savedData.personnelFiles)) {
    savedData.personnelFiles = [];
    migrated = true;
  }
  if (!Array.isArray(savedData.messages)) {
    savedData.messages = [];
    migrated = true;
  }
  for (const user of savedData.users) {
    if (user.password) {
      user.passwordHash = hashPassword(user.password);
      delete user.password;
      migrated = true;
    }
    if (user.role === "Employee" && user.employeeId) {
      const employeeId = String(user.employeeId).trim();
      const conflictingUser = savedData.users.find(candidate =>
        candidate !== user && String(candidate.username || "").toLowerCase() === employeeId.toLowerCase()
      );
      if (conflictingUser) throw new Error(`Employee ID "${employeeId}" conflicts with another login username.`);
      if (user.username !== employeeId) {
        user.username = employeeId;
        migrated = true;
      }
    }
  }
  if (migrated) fs.writeFileSync(DATA_FILE, JSON.stringify(savedData, null, 2));
  return savedData;
}

let data;
let dataLoadedAt = 0;
let dataLoadPromise = null;
const VERCEL_DATA_CACHE_TTL_MS = 5000;

async function saveData() {
  if (pool) {
    await saveDatabaseData(data);
    dataLoadedAt = Date.now();
    return;
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

async function loadVercelData() {
  if (data && Date.now() - dataLoadedAt < VERCEL_DATA_CACHE_TTL_MS) return;
  if (!dataLoadPromise) {
    dataLoadPromise = loadDatabaseData()
      .then(loadedData => {
        data = loadedData;
        dataLoadedAt = Date.now();
      })
      .finally(() => {
        dataLoadPromise = null;
      });
  }
  await dataLoadPromise;
}

const STORAGE_BUCKET = "coreline-personnel";

function storageConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function validateStorageConfig() {
  let supabaseUrl;
  try { supabaseUrl = new URL(process.env.SUPABASE_URL); } catch {
    throw new Error("SUPABASE_URL must be a valid HTTPS project URL.");
  }
  if (supabaseUrl.protocol !== "https:" || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("A valid HTTPS SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  }
}

function storageUrl(storageName) {
  const encodedName = storageName.split("/").map(encodeURIComponent).join("/");
  return `${process.env.SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/${STORAGE_BUCKET}/${encodedName}`;
}

async function storageRequest(storageName, options = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const response = await fetch(storageUrl(storageName), {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(options.headers || {})
    }
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Private document storage request failed (${response.status}): ${body.slice(0, 300)}`);
  }
  return response;
}

async function savePersonnelFile(storageName, buffer, mimeType) {
  if (pool) {
    await storageRequest(storageName, {
      method: "POST",
      headers: { "Content-Type": mimeType, "Content-Length": String(buffer.length), "x-upsert": "false" },
      body: buffer
    });
    return;
  }
  fs.mkdirSync(PERSONNEL_FILE_DIR, { recursive: true });
  fs.writeFileSync(path.join(PERSONNEL_FILE_DIR, storageName), buffer, { flag: "wx" });
}

async function readPersonnelFile(file) {
  if (pool) {
    const response = await storageRequest(file.storageName);
    return Buffer.from(await response.arrayBuffer());
  }
  return fs.promises.readFile(path.join(PERSONNEL_FILE_DIR, file.storageName));
}

async function deleteStoredPersonnelFile(storageName) {
  if (pool) {
    await storageRequest(storageName, { method: "DELETE" });
    return;
  }
  try { await fs.promises.unlink(path.join(PERSONNEL_FILE_DIR, storageName)); } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, passwordHash) {
  if (typeof password !== "string" || typeof passwordHash !== "string") return false;
  const [algorithm, salt, storedHash] = passwordHash.split("$");
  if (algorithm !== "scrypt" || !salt || !storedHash) return false;
  const actualHash = crypto.scryptSync(password, salt, 64);
  const expectedHash = Buffer.from(storedHash, "hex");
  return actualHash.length === expectedHash.length && crypto.timingSafeEqual(actualHash, expectedHash);
}

function findUserByUsername(username) {
  const normalized = String(username || "").trim().toLowerCase();
  return data.users.find(user => user.username.toLowerCase() === normalized);
}

function send(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function readJson(req) {
  if (req.body !== undefined) {
    if (Buffer.isBuffer(req.body)) return Promise.resolve(JSON.parse(req.body.toString("utf8")));
    if (typeof req.body === "string") {
      try { return Promise.resolve(req.body ? JSON.parse(req.body) : {}); }
      catch { return Promise.reject(new Error("Invalid JSON")); }
    }
    return Promise.resolve(req.body || {});
  }
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => { body += chunk; if (body.length > 2e6) req.destroy(); });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error("Invalid JSON")); }
    });
  });
}

function readPersonnelFileBody(req) {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > MAX_PERSONNEL_FILE_SIZE) {
      const error = new Error(`Files must be ${MAX_PERSONNEL_FILE_SIZE / (1024 * 1024)} MB or smaller.`);
      error.statusCode = 413;
      return Promise.reject(error);
    }
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let exceededLimit = false;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_PERSONNEL_FILE_SIZE) {
        exceededLimit = true;
        chunks.length = 0;
        return;
      }
      if (!exceededLimit) chunks.push(chunk);
    });
    req.on("end", () => {
      if (exceededLimit) {
        const error = new Error(`Files must be ${MAX_PERSONNEL_FILE_SIZE / (1024 * 1024)} MB or smaller.`);
        error.statusCode = 413;
        reject(error);
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", reject);
  });
}

function publicPersonnelFile(file) {
  const { storageName, ...details } = file;
  return details;
}

function getAuth(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!token) return null;
  if (!isVercel) return sessions.get(token) || null;

  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;
  const expected = crypto.createHmac("sha256", process.env.VERCEL_SESSION_SECRET).update(payload).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const auth = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return auth.expiresAt > Date.now() ? auth : null;
  } catch {
    return null;
  }
}

function createSessionToken(auth) {
  if (!isVercel) {
    const token = crypto.randomBytes(24).toString("hex");
    sessions.set(token, auth);
    return token;
  }
  const payload = Buffer.from(JSON.stringify({ ...auth, expiresAt: Date.now() + SESSION_DURATION_MS })).toString("base64url");
  const signature = crypto.createHmac("sha256", process.env.VERCEL_SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function requireRole(req, res, roles) {
  const auth = getAuth(req);
  if (!auth) { send(res, 401, { message: "Please log in." }); return null; }
  if (roles && !roles.includes(auth.role)) { send(res, 403, { message: "You do not have permission for this action." }); return null; }
  return auth;
}

function nextId(items, prefix) {
  const numbers = items.map(item => Number(String(item.id).replace(/^\D+/, ""))).filter(Number.isFinite);
  return `${prefix}-${String(Math.max(0, ...numbers) + 1).padStart(3, "0")}`;
}

function employeeName(employeeId) {
  return (data.employees.find(e => e.employeeId === employeeId) || {}).name || "";
}

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function timeToMinutes(time) {
  if (!/^\d{2}:\d{2}$/.test(String(time || ""))) return null;
  const [hours, minutes] = String(time).split(":").map(Number);
  return (hours * 60) + minutes;
}

function attendanceDetails(timeIn, timeOut) {
  const scheduledStart = 8 * 60;
  const graceMinutes = 10;
  const scheduledEnd = 17 * 60;
  const clockInMinutes = timeToMinutes(timeIn);
  const clockOutMinutes = timeToMinutes(timeOut);
  const minutesLate = clockInMinutes === null
    ? 0
    : Math.max(0, clockInMinutes - scheduledStart - graceMinutes);
  const minutesUndertime = clockOutMinutes === null
    ? 0
    : Math.max(0, scheduledEnd - clockOutMinutes);
  return { minutesLate, minutesUndertime };
}

function updateAttendanceStatus(record) {
  const details = attendanceDetails(record.timeIn, record.timeOut);
  if (record.status === "Absent") return record;
  if (details.minutesLate > 0) {
    record.status = "Late";
    record.notes = `${details.minutesLate}-minute late`;
  } else if (record.timeIn && details.minutesUndertime > 0) {
    record.status = "Undertime";
    record.notes = `Left ${details.minutesUndertime} minutes early`;
  } else if (record.timeIn) {
    record.status = "Present";
  }
  return record;
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const filePath = path.resolve(PUBLIC_DIR, `.${requested}`);
  const publicPrefix = `${PUBLIC_DIR}${path.sep}`;
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(publicPrefix)) {
    res.writeHead(404); res.end("Not found"); return;
  }
  let fileInfo;
  try { fileInfo = fs.statSync(filePath); } catch { res.writeHead(404); res.end("Not found"); return; }
  if (!fileInfo.isFile()) { res.writeHead(404); res.end("Not found"); return; }
  const ext = path.extname(filePath).toLowerCase();
  const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
  res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end("Unable to read file");
  });
  stream.pipe(res);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const forwardedRoute = isVercel ? url.searchParams.get("route") : null;
  const pathname = forwardedRoute ? `/api/${forwardedRoute}` : url.pathname;

  if (!pathname.startsWith("/api/")) return serveStatic(req, res);

  try {
    if (req.method === "POST" && pathname === "/api/login") {
      const body = await readJson(req);
      const user = findUserByUsername(body.username);
      if (!user || !verifyPassword(body.password, user.passwordHash)) return send(res, 401, { message: "Invalid username or password." });
      if (!["HR", "Employee"].includes(user.role)) return send(res, 403, { message: "This account role is no longer supported. Contact HR for assistance." });
      const safeUser = { id: user.id, name: user.name, role: user.role, employeeId: user.employeeId };
      const token = createSessionToken(safeUser);
      return send(res, 200, { token, user: safeUser });
    }

    if (req.method === "POST" && pathname === "/api/clock") {
      const body = await readJson(req);
      if (!body.employeeId || !body.password || !["in", "out"].includes(body.action)) {
        return send(res, 400, { message: "Enter your employee login and choose clock in or clock out." });
      }

      const user = data.users.find(u => u.employeeId === body.employeeId && u.role === "Employee" && verifyPassword(body.password, u.passwordHash));
      if (!user || !user.employeeId) return send(res, 401, { message: "Employee login was not recognized." });
      const employee = data.employees.find(e => e.employeeId === user.employeeId);
      if (!employee || employee.status !== "Active") return send(res, 403, { message: "This employee account is inactive or unavailable." });

      const now = new Date();
      const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      let record = data.attendance.find(a => a.employeeId === user.employeeId && a.date === date);

      if (body.action === "in") {
        if (record?.timeIn) return send(res, 409, { message: "You have already clocked in today.", record });
        if (!record) {
          record = {
            id: nextId(data.attendance, "ATT"),
            employeeId: user.employeeId,
            date,
            shift: "Morning",
            timeIn: time,
            timeOut: "",
            status: "Present",
            notes: ""
          };
          data.attendance.push(record);
        } else {
          record.timeIn = time;
          if (!record.status || record.status === "Absent") record.status = "Present";
        }
        updateAttendanceStatus(record);
      } else {
        if (!record?.timeIn) return send(res, 409, { message: "You need to clock in before you can clock out." });
        if (record.timeOut) return send(res, 409, { message: "You have already clocked out today.", record });
        record.timeOut = time;
        updateAttendanceStatus(record);
      }

      await saveData();
      return send(res, 200, { message: `Clock ${body.action === "in" ? "in" : "out"} recorded.`, record, employeeName: employee.name });
    }

    if (req.method === "POST" && pathname === "/api/logout") {
      sessions.delete((req.headers.authorization || "").replace(/^Bearer /, ""));
      return send(res, 200, { message: "Logged out." });
    }

    if (req.method === "GET" && pathname === "/api/session") {
      const auth = getAuth(req);
      return auth ? send(res, 200, { user: auth }) : send(res, 401, { message: "Please log in." });
    }

    if (req.method === "GET" && pathname === "/api/my-record") {
      const auth = requireRole(req, res, ["Employee"]);
      if (!auth) return;
      const employee = data.employees.find(candidate => candidate.employeeId === auth.employeeId);
      return employee ? send(res, 200, employee) : send(res, 404, { message: "Employee record not found." });
    }
    if (req.method === "PUT" && pathname === "/api/my-record") {
      const auth = requireRole(req, res, ["Employee"]);
      if (!auth) return;
      const employee = data.employees.find(candidate => candidate.employeeId === auth.employeeId);
      if (!employee) return send(res, 404, { message: "Employee record not found." });
      const body = await readJson(req);
      const allowedFields = {
        birthday: 10,
        email: 254,
        phone: 40,
        address: 500,
        emergencyContact: 160,
        sssNumber: 80,
        philHealthNumber: 80,
        pagIbigNumber: 80,
        tinNumber: 80
      };
      const submittedFields = Object.keys(body);
      if (!submittedFields.length || submittedFields.some(field => !Object.hasOwn(allowedFields, field))) {
        return send(res, 400, { message: "Only personal contact and government ID details can be changed here." });
      }
      const updates = {};
      for (const [field, rawValue] of Object.entries(body)) {
        if (typeof rawValue !== "string") return send(res, 400, { message: "Profile details must be text." });
        const value = rawValue.trim();
        if (value.length > allowedFields[field]) return send(res, 400, { message: `${field} is too long.` });
        updates[field] = value;
      }
      if (updates.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email)) {
        return send(res, 400, { message: "Enter a valid email address." });
      }
      if (updates.birthday) {
        const birthdayDate = new Date(`${updates.birthday}T00:00:00Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(updates.birthday) || Number.isNaN(birthdayDate.getTime()) || birthdayDate.toISOString().slice(0, 10) !== updates.birthday) {
          return send(res, 400, { message: "Enter a valid date of birth." });
        }
      }
      Object.assign(employee, updates);
      await saveData();
      return send(res, 200, employee);
    }

    if (req.method === "POST" && pathname === "/api/change-password") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const body = await readJson(req);
      if (typeof body.currentPassword !== "string" || typeof body.newPassword !== "string" || typeof body.confirmPassword !== "string") {
        return send(res, 400, { message: "Complete all password fields." });
      }
      if (body.newPassword.length < 8) return send(res, 400, { message: "Your new password must be at least 8 characters." });
      if (body.newPassword !== body.confirmPassword) return send(res, 400, { message: "New password and confirmation do not match." });
      const user = data.users.find(candidate => candidate.id === auth.id);
      if (!user || !verifyPassword(body.currentPassword, user.passwordHash)) {
        return send(res, 400, { message: "Your current password is incorrect." });
      }
      user.passwordHash = hashPassword(body.newPassword);
      await saveData();
      return send(res, 200, { message: "Password updated successfully." });
    }

    if (req.method === "GET" && pathname === "/api/employees") {
      const auth = requireRole(req, res, ["HR"]);
      if (!auth) return;
      return send(res, 200, data.employees.map(employee => ({
        ...employee,
        hasAccount: auth.role === "HR" && data.users.some(user => user.employeeId === employee.employeeId && user.role === "Employee")
      })));
    }
    if (req.method === "POST" && pathname === "/api/employees") {
      if (!requireRole(req, res, ["HR"])) return;
      const body = await readJson(req);
      if (!body.name || !body.position) return send(res, 400, { message: "Name and position are required." });
      const id = String(body.employeeId || `EMP-${String(data.employees.length + 1).padStart(3, "0")}`).trim();
      if (data.employees.some(e => e.employeeId === id)) return send(res, 409, { message: "Employee ID already exists." });
      const accountPassword = String(body.accountPassword || "");
      if (!accountPassword) return send(res, 400, { message: "An initial password is required." });
      if (accountPassword.length < 8) return send(res, 400, { message: "The initial password must be at least 8 characters." });
      if (findUserByUsername(id)) return send(res, 409, { message: "Employee ID conflicts with an existing login username." });
      const employee = {
        id,
        employeeId: id,
        name: body.name,
        email: body.email || "",
        phone: body.phone || "",
        birthday: body.birthday || "",
        address: body.address || "",
        sssNumber: body.sssNumber || "",
        philHealthNumber: body.philHealthNumber || "",
        pagIbigNumber: body.pagIbigNumber || "",
        tinNumber: body.tinNumber || "",
        position: body.position,
        department: body.department || "",
        manager: body.manager || "",
        status: body.status || "Active",
        dateHired: body.dateHired || "",
        createdAt: new Date().toISOString(),
        emergencyContact: body.emergencyContact || ""
      };
      data.employees.push(employee);
      data.users.push({
        id: nextId(data.users, "USR"),
        username: id,
        passwordHash: hashPassword(accountPassword),
        name: employee.name,
        role: "Employee",
        employeeId: id
      });
      data.leaveBalances.push({ employeeId: id, vacation: 10, sick: 10, emergency: 5 });
      await saveData();
      return send(res, 201, { ...employee, hasAccount: true });
    }
    if (req.method === "PUT" && /^\/api\/employees\/[^/]+\/profile\/(personal|government|employment)$/.test(pathname)) {
      if (!requireRole(req, res, ["HR"])) return;
      const [, , , rawId, , section] = pathname.split("/");
      const id = decodeURIComponent(rawId);
      const employee = data.employees.find(candidate => candidate.employeeId === id);
      if (!employee) return send(res, 404, { message: "Employee not found." });
      const body = await readJson(req);
      const sectionFields = {
        personal: {
          name: 160,
          birthday: 10,
          email: 254,
          phone: 40,
          address: 500,
          emergencyContact: 160
        },
        government: {
          sssNumber: 80,
          philHealthNumber: 80,
          pagIbigNumber: 80,
          tinNumber: 80
        },
        employment: {
          dateHired: 10,
          position: 120,
          department: 120,
          manager: 160,
          status: 20
        }
      };
      const allowedFields = sectionFields[section];
      const submittedFields = Object.keys(body);
      if (!submittedFields.length || submittedFields.some(field => !Object.hasOwn(allowedFields, field))) {
        return send(res, 400, { message: "Only fields in this employee record section can be changed." });
      }
      const updates = {};
      for (const [field, rawValue] of Object.entries(body)) {
        if (typeof rawValue !== "string") return send(res, 400, { message: "Profile details must be text." });
        const value = rawValue.trim();
        if (value.length > allowedFields[field]) return send(res, 400, { message: `${field} is too long.` });
        updates[field] = value;
      }
      if (updates.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email)) {
        return send(res, 400, { message: "Enter a valid email address." });
      }
      for (const dateField of ["birthday", "dateHired"]) {
        if (updates[dateField]) {
          const date = new Date(`${updates[dateField]}T00:00:00Z`);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(updates[dateField]) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== updates[dateField]) {
            return send(res, 400, { message: `Enter a valid ${dateField === "birthday" ? "date of birth" : "hire date"}.` });
          }
        }
      }
      if (updates.status && !["Active", "Inactive"].includes(updates.status)) {
        return send(res, 400, { message: "Choose a valid employee status." });
      }
      Object.assign(employee, updates);
      if (updates.name) {
        const account = data.users.find(user => user.employeeId === id && user.role === "Employee");
        if (account) account.name = updates.name;
      }
      await saveData();
      return send(res, 200, employee);
    }
    if (req.method === "PUT" && /^\/api\/employees\/[^/]+$/.test(pathname)) {
      if (!requireRole(req, res, ["HR"])) return;
      const id = decodeURIComponent(pathname.split("/").pop());
      const index = data.employees.findIndex(e => e.employeeId === id);
      if (index === -1) return send(res, 404, { message: "Employee not found." });
      const body = await readJson(req);
      const accountPassword = String(body.accountPassword || "");
      const accountIndex = data.users.findIndex(user => user.employeeId === id && user.role === "Employee");
      const existingAccount = accountIndex >= 0 ? data.users[accountIndex] : null;
      const duplicateUsername = findUserByUsername(id);
      if (duplicateUsername && duplicateUsername !== existingAccount) return send(res, 409, { message: "Employee ID conflicts with an existing login username." });
      if (!existingAccount && !accountPassword) return send(res, 400, { message: "Set an initial password to create this employee account." });
      if (accountPassword && accountPassword.length < 8) return send(res, 400, { message: "The password must be at least 8 characters." });

      const { accountUsername: ignoredUsername, accountPassword: ignoredPassword, ...employeeFields } = body;
      data.employees[index] = { ...data.employees[index], ...employeeFields, id: data.employees[index].id };
      if (existingAccount) {
        existingAccount.username = id;
        existingAccount.name = data.employees[index].name;
        if (accountPassword) existingAccount.passwordHash = hashPassword(accountPassword);
      } else {
        data.users.push({
          id: nextId(data.users, "USR"),
          username: id,
          passwordHash: hashPassword(accountPassword),
          name: data.employees[index].name,
          role: "Employee",
          employeeId: id
        });
      }
      await saveData();
      return send(res, 200, { ...data.employees[index], hasAccount: true });
    }
    if (req.method === "POST" && /^\/api\/employees\/[^/]+\/reset-password$/.test(pathname)) {
      if (!requireRole(req, res, ["HR"])) return;
      const id = decodeURIComponent(pathname.split("/")[3]);
      const employee = data.employees.find(candidate => candidate.employeeId === id);
      if (!employee) return send(res, 404, { message: "Employee not found." });
      const user = data.users.find(candidate => candidate.employeeId === id && candidate.role === "Employee");
      if (!user) return send(res, 404, { message: "This employee does not have a login account yet. Edit the employee record to create one." });
      const body = await readJson(req);
      if (typeof body.newPassword !== "string" || typeof body.confirmPassword !== "string") {
        return send(res, 400, { message: "Enter and confirm the new password." });
      }
      if (body.newPassword.length < 8) return send(res, 400, { message: "The new password must be at least 8 characters." });
      if (body.newPassword !== body.confirmPassword) return send(res, 400, { message: "New password and confirmation do not match." });
      user.passwordHash = hashPassword(body.newPassword);
      await saveData();
      return send(res, 200, { message: `Password reset for ${employee.name}.` });
    }
    if (req.method === "GET" && pathname === "/api/201-files") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const files = data.personnelFiles
        .filter(file => auth.role === "HR" || file.employeeId === auth.employeeId)
        .sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt))
        .map(publicPersonnelFile);
      return send(res, 200, files);
    }
    if (req.method === "POST" && pathname === "/api/201-files") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const employeeId = auth.role === "Employee" ? auth.employeeId : String(req.headers["x-employee-id"] || "").trim();
      const employee = data.employees.find(candidate => candidate.employeeId === employeeId);
      if (!employee) return send(res, 404, { message: "Employee record not found." });

      const category = String(req.headers["x-document-category"] || "").trim();
      if (!PERSONNEL_FILE_CATEGORIES.includes(category)) return send(res, 400, { message: "Choose a valid document category." });
      if (Number(req.headers["content-length"]) > MAX_PERSONNEL_FILE_SIZE) {
        req.resume();
        return send(res, 413, { message: `Files must be ${MAX_PERSONNEL_FILE_SIZE / (1024 * 1024)} MB or smaller.` });
      }
      let originalName;
      try {
        originalName = decodeURIComponent(String(req.headers["x-file-name"] || ""));
      } catch {
        return send(res, 400, { message: "The file name is invalid." });
      }
      originalName = originalName.replace(/[\\/]/g, "/").split("/").pop().replace(/[\u0000-\u001f\u007f]/g, "").trim();
      if (!originalName || originalName.length > 255) return send(res, 400, { message: "Choose a file with a valid name." });

      const extension = path.extname(originalName).toLowerCase();
      const fileType = PERSONNEL_FILE_TYPES[extension];
      if (!fileType || String(req.headers["content-type"] || "").toLowerCase() !== fileType.mimeType) {
        return send(res, 415, { message: "Upload a PDF, JPG, or PNG file." });
      }
      const buffer = await readPersonnelFileBody(req);
      if (!buffer.length) return send(res, 400, { message: "The selected file is empty." });
      if (!fileType.signature(buffer)) return send(res, 415, { message: "The file contents do not match the selected file type." });

      const id = crypto.randomUUID();
      const storageName = `${id}${extension}`;
      const record = {
        id,
        employeeId,
        employeeName: employee.name,
        category,
        fileName: originalName,
        mimeType: fileType.mimeType,
        size: buffer.length,
        status: auth.role === "HR" ? "Accepted" : "Pending review",
        uploadedAt: new Date().toISOString(),
        uploadedBy: auth.name,
        uploadedById: auth.id,
        reviewedAt: auth.role === "HR" ? new Date().toISOString() : "",
        reviewedBy: auth.role === "HR" ? auth.name : "",
        reviewedById: auth.role === "HR" ? auth.id : "",
        reviewNote: "",
        storageName
      };
      try {
        await savePersonnelFile(storageName, buffer, fileType.mimeType);
        data.personnelFiles.push(record);
        await saveData();
      } catch (error) {
        data.personnelFiles = data.personnelFiles.filter(file => file.id !== id);
        try { await deleteStoredPersonnelFile(storageName); } catch (cleanupError) {
          if (cleanupError.code !== "ENOENT") console.error("Unable to clean up a failed personnel document upload.", cleanupError);
        }
        throw error;
      }
      return send(res, 201, publicPersonnelFile(record));
    }
    if (req.method === "GET" && /^\/api\/201-files\/[^/]+\/(download|preview)$/.test(pathname)) {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const id = decodeURIComponent(pathname.split("/")[3]);
      const file = data.personnelFiles.find(candidate =>
        candidate.id === id && (auth.role === "HR" || candidate.employeeId === auth.employeeId)
      );
      if (!file) return send(res, 404, { message: "Document not found." });
      let buffer;
      try { buffer = await readPersonnelFile(file); } catch (error) {
        if (error.message.includes("(404)")) return send(res, 404, { message: "The stored document is unavailable." });
        throw error;
      }
      const disposition = pathname.endsWith("/preview") ? "inline" : "attachment";
      res.writeHead(200, {
        "Content-Type": file.mimeType,
        "Content-Length": buffer.length,
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff"
      });
      return res.end(buffer);
    }
    if (req.method === "PUT" && /^\/api\/201-files\/[^/]+\/review$/.test(pathname)) {
      const auth = requireRole(req, res, ["HR"]);
      if (!auth) return;
      const id = decodeURIComponent(pathname.split("/")[3]);
      const file = data.personnelFiles.find(candidate => candidate.id === id);
      if (!file) return send(res, 404, { message: "Document not found." });
      const body = await readJson(req);
      if (!["Accepted", "Needs revision"].includes(body.status)) return send(res, 400, { message: "Choose Accepted or Needs revision." });
      const reviewNote = String(body.reviewNote || "").trim();
      if (reviewNote.length > 500) return send(res, 400, { message: "Review notes must be 500 characters or fewer." });
      if (body.status === "Needs revision" && !reviewNote) return send(res, 400, { message: "Add a note explaining what needs to be corrected." });
      file.status = body.status;
      file.reviewedAt = new Date().toISOString();
      file.reviewedBy = auth.name;
      file.reviewedById = auth.id;
      file.reviewNote = reviewNote;
      await saveData();
      return send(res, 200, publicPersonnelFile(file));
    }
    if (req.method === "DELETE" && /^\/api\/201-files\/[^/]+$/.test(pathname)) {
      if (!requireRole(req, res, ["HR"])) return;
      const id = decodeURIComponent(pathname.split("/").pop());
      const index = data.personnelFiles.findIndex(candidate => candidate.id === id);
      if (index === -1) return send(res, 404, { message: "Document not found." });
      const [file] = data.personnelFiles.splice(index, 1);
      await saveData();
      await deleteStoredPersonnelFile(file.storageName);
      return send(res, 200, { message: "Document deleted." });
    }
    if (req.method === "DELETE" && /^\/api\/employees\/[^/]+$/.test(pathname)) {
      if (!requireRole(req, res, ["HR"])) return;
      const id = decodeURIComponent(pathname.split("/").pop());
      data.employees = data.employees.filter(e => e.employeeId !== id);
      data.users = data.users.filter(user => user.employeeId !== id);
      data.leaveBalances = data.leaveBalances.filter(balance => balance.employeeId !== id);
      data.messages = (data.messages || []).filter(message => message.employeeId !== id);
      const removedPersonnelFiles = data.personnelFiles.filter(file => file.employeeId === id);
      data.personnelFiles = data.personnelFiles.filter(file => file.employeeId !== id);
      await saveData();
      for (const file of removedPersonnelFiles) {
        await deleteStoredPersonnelFile(file.storageName);
      }
      return send(res, 200, { message: "Employee deleted." });
    }

    if (req.method === "GET" && pathname === "/api/attendance") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const records = auth.role === "Employee" ? data.attendance.filter(a => a.employeeId === auth.employeeId) : data.attendance;
      return send(res, 200, records);
    }
    if (req.method === "POST" && pathname === "/api/attendance") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const body = await readJson(req);
      const employeeId = auth.role === "Employee" ? auth.employeeId : body.employeeId;
      if (!employeeId || !body.date) return send(res, 400, { message: "Employee and date are required." });
      const existing = data.attendance.find(a => a.employeeId === employeeId && a.date === body.date);
      if (existing) return send(res, 409, { message: "Attendance already exists for this employee and date." });
      const record = { id: nextId(data.attendance, "ATT"), employeeId, date: body.date, shift: body.shift || "Morning", timeIn: body.timeIn || "", timeOut: body.timeOut || "", status: body.status || "Present", notes: body.notes || "" };
      updateAttendanceStatus(record);
      data.attendance.push(record);
      await saveData();
      return send(res, 201, record);
    }

    if (req.method === "GET" && pathname === "/api/messages") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      if (!Array.isArray(data.messages)) data.messages = [];
      const messages = auth.role === "HR"
        ? data.messages
        : data.messages.filter(message => message.employeeId === auth.employeeId);
      return send(res, 200, [...messages].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
    }
    if (req.method === "POST" && pathname === "/api/messages") {
      const auth = requireRole(req, res, ["Employee"]);
      if (!auth) return;
      const body = await readJson(req);
      if (!String(body.subject || "").trim() || !String(body.message || "").trim()) {
        return send(res, 400, { message: "Subject and message are required." });
      }
      if (!Array.isArray(data.messages)) data.messages = [];
      const record = {
        id: nextId(data.messages, "MSG"),
        employeeId: auth.employeeId,
        employeeName: employeeName(auth.employeeId),
        subject: String(body.subject).trim(),
        message: String(body.message).trim(),
        status: "Unread",
        reply: "",
        repliedBy: "",
        repliedAt: "",
        createdAt: new Date().toISOString()
      };
      data.messages.push(record);
      await saveData();
      return send(res, 201, record);
    }
    if (req.method === "PUT" && /^\/api\/messages\/[^/]+\/reply$/.test(pathname)) {
      const auth = requireRole(req, res, ["HR"]);
      if (!auth) return;
      const id = decodeURIComponent(pathname.split("/")[3]);
      const record = data.messages?.find(message => message.id === id);
      if (!record) return send(res, 404, { message: "Urgent message not found." });
      const body = await readJson(req);
      if (!String(body.reply || "").trim()) return send(res, 400, { message: "Enter a reply." });
      record.reply = String(body.reply).trim();
      record.repliedBy = auth.name;
      record.repliedAt = new Date().toISOString();
      record.status = "Replied";
      await saveData();
      return send(res, 200, record);
    }

    if (req.method === "GET" && pathname === "/api/leaves") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const records = auth.role === "Employee" ? data.leaves.filter(l => l.employeeId === auth.employeeId) : data.leaves;
      return send(res, 200, records);
    }
    if (req.method === "POST" && pathname === "/api/leaves") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const body = await readJson(req);
      const employeeId = auth.role === "Employee" ? auth.employeeId : body.employeeId;
      if (!employeeId || !body.type || !body.startDate || !body.endDate) return send(res, 400, { message: "Complete the required leave fields." });
      const record = { id: nextId(data.leaves, "LEV"), employeeId, employeeName: employeeName(employeeId), type: body.type, startDate: body.startDate, endDate: body.endDate, reason: body.reason || "", status: "Pending", reviewedBy: "", reviewedAt: "", approvedAt: "", createdAt: new Date().toISOString() };
      data.leaves.push(record);
      await saveData();
      return send(res, 201, record);
    }
    if (req.method === "PUT" && /^\/api\/leaves\/[^/]+\/status$/.test(pathname)) {
      const auth = requireRole(req, res, ["HR"]);
      if (!auth) return;
      const id = decodeURIComponent(pathname.split("/")[3]);
      const index = data.leaves.findIndex(l => l.id === id);
      if (index === -1) return send(res, 404, { message: "Leave request not found." });
      const body = await readJson(req);
      if (!["Approved", "Rejected"].includes(body.status)) return send(res, 400, { message: "Invalid status." });
      data.leaves[index].status = body.status;
      data.leaves[index].reviewedBy = auth.name;
      data.leaves[index].reviewedAt = new Date().toISOString();
      data.leaves[index].approvedAt = data.leaves[index].reviewedAt;
      await saveData();
      return send(res, 200, data.leaves[index]);
    }

    if (req.method === "GET" && pathname === "/api/balances") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const balances = auth.role === "Employee" ? data.leaveBalances.filter(b => b.employeeId === auth.employeeId) : data.leaveBalances;
      return send(res, 200, balances);
    }
    if (req.method === "GET" && pathname === "/api/dashboard") {
      const auth = requireRole(req, res, ["HR", "Employee"]);
      if (!auth) return;
      const today = localDateString();
      return send(res, 200, {
        employees: data.employees.filter(e => e.status === "Active").length,
        todayAttendance: data.attendance.filter(a => a.date === today).length,
        todayLate: data.attendance.filter(a => a.date === today && a.status === "Late").length,
        todayAbsent: data.attendance.filter(a => a.date === today && a.status === "Absent").length,
        pendingLeaves: data.leaves.filter(l => l.status === "Pending").length,
        approvedLeaves: data.leaves.filter(l => l.status === "Approved").length
      });
    }

    send(res, 404, { message: "API endpoint not found." });
  } catch (error) {
    send(res, error.statusCode || 500, { message: error.message || "Server error." });
  }
}

const server = http.createServer(handleRequest);

async function startServer() {
  if (pool) {
    if (!storageConfigured()) {
      throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when DATABASE_URL is configured.");
    }
    validateStorageConfig();
    data = await loadDatabaseData();
  } else {
    data = loadLocalData();
  }
  server.listen(PORT, () => {
    console.log(`Coreline HRIS running at http://localhost:${PORT}${pool ? " (Supabase)" : ""}`);
  });
}

async function vercelHandler(req, res) {
  try {
    if (!pool) throw new Error("DATABASE_URL is required for the Vercel deployment.");
    if (!storageConfigured()) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the Vercel deployment.");
    if (typeof process.env.VERCEL_SESSION_SECRET !== "string" || process.env.VERCEL_SESSION_SECRET.length < 32) {
      throw new Error("VERCEL_SESSION_SECRET must contain at least 32 characters.");
    }
    validateStorageConfig();
    await loadVercelData();
    await handleRequest(req, res);
  } catch (error) {
    console.error(`Vercel request failed: ${error.message}`);
    if (!res.headersSent) send(res, 500, { message: "The server could not complete this request. Check the Vercel function logs." });
    else res.end();
  }
}

if (require.main === module) {
  startServer().catch(error => {
    console.error(`Unable to start Coreline HRIS: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = vercelHandler;

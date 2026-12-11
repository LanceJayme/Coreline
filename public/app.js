const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

let token = localStorage.getItem("kldhj_token");
let currentUser = null;
let employees = [];
let attendance = [];
let leaves = [];
let balances = [];
let personnelFiles = [];
let messages = [];
let myEmployeeRecord = null;
let notifications = [];
let readNotificationIds = new Set();
let personnelPreviewUrl = "";

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, { ...options, headers });
  let payload = {};
  try { payload = await response.json(); } catch {}
  if (!response.ok) throw new Error(payload.message || "Request failed.");
  return payload;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char]));
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2400);
}

function badge(value) {
  const badgeClass = String(value).toLowerCase().replace(/\s+/g, "-");
  return `<span class="badge ${badgeClass}">${escapeHtml(value)}</span>`;
}

function notificationStorageKey() {
  return `kldhj_notifications_${currentUser.id}`;
}

function themeStorageKey() {
  return `kldhj_theme_${currentUser.id}`;
}

function applyTheme(theme) {
  document.body.classList.toggle("dark-mode", theme === "dark");
}

function updateNotifications() {
  const visibleLeaves = currentUser.role === "Employee" ? leaves.filter(leave => leave.employeeId === currentUser.employeeId) : leaves;
  const visibleAttendance = currentUser.role === "Employee" ? attendance.filter(record => record.employeeId === currentUser.employeeId) : attendance;
  const visibleEmployees = currentUser.role === "Employee" ? [] : employees;
  const personnelFileNotifications = personnelFiles.flatMap(file => {
    if (currentUser.role === "HR" && file.status === "Pending review") {
      return [{
        id: `personnel-file-${file.id}-pending`,
        date: file.uploadedAt,
        title: "Personnel document needs review",
        message: `${file.employeeName} · ${file.category}`,
        page: "personnel-files",
        filter: `employee:${file.employeeId}`
      }];
    }
    if (currentUser.role === "Employee" && file.reviewedAt && file.uploadedById !== file.reviewedById) {
      return [{
        id: `personnel-file-${file.id}-${file.status.toLowerCase().replace(/\s+/g, "-")}`,
        date: file.reviewedAt,
        title: `Personnel document ${file.status.toLowerCase()}`,
        message: `${file.category}${file.reviewNote ? ` · ${file.reviewNote}` : ""}`,
        page: "personnel-files",
        filter: ""
      }];
    }
    return [];
  });
  notifications = [
    ...messages
      .filter(message => currentUser.role === "HR" ? message.status === "Unread" : Boolean(message.repliedAt))
      .map(message => ({
        id: `message-${message.id}-${message.status.toLowerCase().replace(/\s+/g,"-")}`,
        date: message.repliedAt || message.createdAt,
        title: currentUser.role === "HR" ? "Urgent employee message" : "Urgent message replied",
        message: `${message.employeeName} · ${message.subject}`,
        page: "messages",
        filter: ""
      })),
    ...visibleLeaves.map(leave => {
      const reviewed = leave.status === "Approved" || leave.status === "Rejected";
      const date = reviewed ? (leave.reviewedAt || leave.approvedAt || leave.createdAt) : (leave.createdAt || leave.startDate);
      return {
        id: `leave-${leave.id}-${leave.status.toLowerCase()}`,
        date,
        title: reviewed ? `Leave request ${leave.status.toLowerCase()}` : "New leave request",
        message: `${leave.employeeName} · ${leave.type} leave`,
        page: "leaves",
        filter: leave.status
      };
    }),
    ...personnelFileNotifications,
    ...visibleAttendance.map(record => ({
      id: `attendance-${record.id}`,
      date: `${record.date}T${record.timeIn || "00:00"}:00`,
      title: "Attendance recorded",
      message: `${employeeNameFor(record.employeeId)} · ${record.status}${record.timeIn ? ` · ${formatTime(record.timeIn)}` : ""}`,
      page: "attendance",
      filter: `date:${record.date}`
    })),
    ...visibleEmployees.filter(employee => employee.createdAt).map(employee => ({
      id: `employee-${employee.employeeId}`,
      date: employee.createdAt,
      title: "Employee added",
      message: `${employee.name} · ${employee.employeeId}`,
      page: "employees",
      filter: `employee:${employee.employeeId}`
    }))
  ].filter(notification => notification.date)
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, 10);
  renderNotifications();
}

function renderNotifications() {
  const unreadCount = notifications.filter(notification => !readNotificationIds.has(notification.id)).length;
  const count = $("#notificationCount");
  count.textContent = unreadCount > 9 ? "9+" : String(unreadCount);
  count.classList.toggle("hidden", unreadCount === 0);
  $("#notificationBell").setAttribute("aria-label", unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications");
  $("#notificationSummary").textContent = unreadCount ? `${unreadCount} unread` : "You’re all caught up";
  $("#markAllNotificationsRead").disabled = unreadCount === 0;
  $("#notificationList").innerHTML = notifications.map(notification => {
    const read = readNotificationIds.has(notification.id);
    return `<button type="button" class="notification-item ${read ? "is-read" : "is-unread"}" data-notification-id="${escapeHtml(notification.id)}">
      <span class="notification-item-copy"><strong>${escapeHtml(notification.title)}</strong><span>${escapeHtml(notification.message)}</span><time>${escapeHtml(formatActivityDate(notification.date))}</time></span>
      <span class="notification-state">${read ? "Read" : "Unread"}</span>
    </button>`;
  }).join("") || `<p class="notification-empty">No notifications yet.</p>`;
}

function markNotificationRead(id) {
  readNotificationIds.add(id);
  localStorage.setItem(notificationStorageKey(), [...readNotificationIds].join(","));
  renderNotifications();
}

async function login(username, password) {
  try {
    const result = await api("/api/login", { method: "POST", body: JSON.stringify({ username, password }) });
    token = result.token;
    localStorage.setItem("kldhj_token", token);
    currentUser = result.user;
    await openApp();
  } catch (error) {
    $("#loginError").textContent = error.message;
  }
}

let selectedClockAction = "in";

function setEntryPanel(panelName) {
  const showLogin = panelName === "login";
  const track = $("#entryTrack");
  track.scrollLeft = 0;
  track.classList.toggle("show-login", showLogin);
  $$(".entry-panel").forEach(panel => {
    const active = panel.classList.contains(showLogin ? "login-entry" : "clock-entry");
    panel.setAttribute("aria-hidden", String(!active));
    panel.inert = !active;
    if (active && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const direction = showLogin ? 1 : -1;
      panel.querySelector(".entry-main").animate([
        { opacity: 0.72, transform: `translateX(${direction * 20}px) translateY(5px)` },
        { opacity: 1, transform: "translateX(0) translateY(0)" }
      ], { duration: 520, easing: "cubic-bezier(.2,.75,.25,1)" });
      const rail = panel.querySelector(".entry-rail");
      if (rail) {
        rail.animate([
          { opacity: 0.65 },
          { opacity: 1 }
        ], { duration: 440, easing: "ease-out" });
      }
    }
  });
  if (showLogin) $("#username").focus({ preventScroll: true });
  else $("#clockUsername").focus({ preventScroll: true });
}

function updateLiveClock() {
  const now = new Date();
  $("#liveTime").textContent = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }).format(now);
  $("#liveDate").textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(now);
}

async function submitClockAction(event) {
  event.preventDefault();
  $("#clockError").textContent = "";
  $("#clockResult").classList.add("hidden");
  const form = new FormData(event.currentTarget);
  try {
    const result = await api("/api/clock", {
      method: "POST",
      body: JSON.stringify({
        employeeId: form.get("employeeId").trim(),
        password: form.get("password"),
        action: selectedClockAction
      })
    });
    $("#clockResult").innerHTML = `<strong>${escapeHtml(result.employeeName)}</strong><span>${escapeHtml(result.message)}</span><small>${escapeHtml(formatDate(result.record.date))} · ${escapeHtml(formatTime(selectedClockAction === "in" ? result.record.timeIn : result.record.timeOut))}</small>`;
    $("#clockResult").classList.remove("hidden");
    $("#clockPassword").value = "";
  } catch (error) {
    $("#clockError").textContent = error.message;
  }
}

async function openApp() {
  const session = await api("/api/session");
  currentUser = session.user;
  readNotificationIds = new Set((localStorage.getItem(notificationStorageKey()) || "").split(",").filter(Boolean));
  applyTheme(localStorage.getItem(themeStorageKey()) || "light");
  $("#entryScreen").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#userName").textContent = currentUser.name;
  $("#userRole").textContent = currentUser.role;
  $("#avatar").textContent = currentUser.name.split(" ").map(n => n[0]).slice(0, 2).join("");
  $$(".hr-only").forEach(el => el.style.display = currentUser.role === "HR" ? "" : "none");
  await loadPage("dashboard");
}

async function loadData() {
  const requests = [api("/api/attendance"), api("/api/leaves"), api("/api/balances"), api("/api/messages")];
  if (currentUser.role === "HR") requests.push(api("/api/employees"));
  else requests.push(api("/api/my-record"));
  requests.push(api("/api/201-files"));
  const results = await Promise.all(requests);
  attendance = results[0];
  leaves = results[1];
  balances = results[2];
  messages = results[3];
  if (currentUser.role === "HR") {
    employees = results[4];
    myEmployeeRecord = null;
    personnelFiles = results[5];
  } else {
    employees = [];
    myEmployeeRecord = results[4];
    personnelFiles = results[5];
  }
  updateNotifications();
}

async function loadPage(page, filter = "") {
  $$(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.page === page));
  const titles = { dashboard: ["Overview", "Dashboard"], employees: ["Employee directory", "Employees"], "personnel-files": [currentUser.role === "HR" ? "Personnel files" : "Your records", currentUser.role === "HR" ? "Employee Records" : "My Records"], attendance: ["Daily records", "Attendance"], leaves: ["Requests and balances", "Leave Management"], messages: ["Employee support", "Urgent messages"], reports: ["Analytics", "Reports"], settings: ["Preferences", "Settings"] };
  $("#pageKicker").textContent = titles[page]?.[0] || "";
  $("#pageTitle").textContent = titles[page]?.[1] || "";
  const personnelNavLabel = document.querySelector('[data-page="personnel-files"] .nav-label');
  if (personnelNavLabel) personnelNavLabel.textContent = currentUser.role === "HR" ? "Employee Records" : "My Records";
  await loadData();
  if (page === "dashboard") renderDashboard();
  if (page === "employees") renderEmployees(filter);
  if (page === "personnel-files") renderPersonnelFiles(filter);
  if (page === "attendance") renderAttendance(filter);
  if (page === "leaves") renderLeaves(filter);
  if (page === "messages") renderMessages();
  if (page === "reports") renderReports(filter);
  if (page === "settings") renderSettings();
}

function employeeOptions() {
  return employees.map(e => `<option value="${escapeHtml(e.employeeId)}">${escapeHtml(e.name)}</option>`).join("");
}

function formatFileSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderPersonnelFiles(initialFilter = "") {
  const isHr = currentUser.role === "HR";
  if (!isHr) {
    renderPersonnelRecord(myEmployeeRecord, false);
    return;
  }
  if (initialFilter.startsWith("employee:")) {
    const employee = employees.find(candidate => candidate.employeeId === initialFilter.slice("employee:".length));
    if (employee) {
      renderPersonnelRecord(employee, true);
      return;
    }
  }
  renderPersonnelDirectory();
}

function renderPersonnelDirectory() {
  const activeCount = employees.filter(employee => employee.status === "Active").length;
  const pendingCount = personnelFiles.filter(file => file.status === "Pending review").length;
  const departments = [...new Set(employees.map(employee => employee.department).filter(Boolean))].sort();
  $("#content").innerHTML = `
    <div class="personnel-intro">
      <div><h3>Employee Records</h3><p>Select an employee to open their personnel record and documents.</p></div>
      <button type="button" class="btn primary" id="addEmployee">+ Add employee</button>
    </div>
    <div class="stats personnel-stats">
      <div class="stat"><span class="stat-label">Employees</span><strong class="stat-value">${employees.length}</strong><span class="stat-detail">All employee records</span></div>
      <div class="stat"><span class="stat-label">Active</span><strong class="stat-value">${activeCount}</strong><span class="stat-detail">Currently active</span></div>
      <div class="stat"><span class="stat-label">Awaiting review</span><strong class="stat-value">${pendingCount}</strong><span class="stat-detail">Employee document submissions</span></div>
    </div>
    <div class="panel">
      <div class="panel-header"><h3>Personnel directory</h3><div class="toolbar"><input id="personnelSearch" placeholder="Search name or employee ID"><select id="personnelDepartment"><option value="">All departments</option>${departments.map(department => `<option>${escapeHtml(department)}</option>`).join("")}</select><select id="personnelStatus"><option value="">All statuses</option><option>Active</option><option>Inactive</option></select></div></div>
      <table><thead><tr><th>Employee</th><th>Position</th><th>Department</th><th>Status</th><th>Documents</th><th></th></tr></thead><tbody id="personnelEmployeeRows"></tbody></table>
    </div>`;
  const applyFilters = () => {
    const term = $("#personnelSearch").value.trim().toLowerCase();
    const department = $("#personnelDepartment").value;
    const status = $("#personnelStatus").value;
    const filtered = employees.filter(employee =>
      `${employee.employeeId} ${employee.name} ${employee.position} ${employee.department}`.toLowerCase().includes(term) &&
      (!department || employee.department === department) &&
      (!status || employee.status === status)
    );
    $("#personnelEmployeeRows").innerHTML = filtered.map(employee => {
      const count = personnelFiles.filter(file => file.employeeId === employee.employeeId).length;
      const pending = personnelFiles.filter(file => file.employeeId === employee.employeeId && file.status === "Pending review").length;
      return `<tr>
        <td><strong>${escapeHtml(employee.name)}</strong><br><span class="personnel-directory-id">${escapeHtml(employee.employeeId)} · ${escapeHtml(employee.email || "No email")}</span></td>
        <td>${escapeHtml(employee.position || "—")}</td><td>${escapeHtml(employee.department || "—")}</td>
        <td>${badge(employee.status || "Active")}</td>
        <td>${count} document${count === 1 ? "" : "s"}${pending ? `<br><span class="personnel-pending-count">${pending} pending review</span>` : ""}</td>
        <td><button class="action" data-open-personnel-record="${escapeHtml(employee.employeeId)}">View record</button></td>
      </tr>`;
    }).join("") || `<tr><td colspan="6">No employees found.</td></tr>`;
    $$("[data-open-personnel-record]").forEach(button => button.addEventListener("click", () => loadPage("personnel-files", `employee:${button.dataset.openPersonnelRecord}`)));
  };
  $("#personnelSearch").addEventListener("input", applyFilters);
  $("#personnelDepartment").addEventListener("change", applyFilters);
  $("#personnelStatus").addEventListener("change", applyFilters);
  $("#addEmployee").addEventListener("click", () => employeeModal());
  applyFilters();
}

function renderPersonnelRecord(employee, isHr) {
  if (!employee) {
    $("#content").innerHTML = `<p class="empty-state">Employee record not found.</p>`;
    return;
  }
  const employeeFiles = personnelFiles.filter(file => file.employeeId === employee.employeeId);
  const employeeAttendance = attendance.filter(record => record.employeeId === employee.employeeId).sort((a, b) => b.date.localeCompare(a.date));
  const employeeLeaves = leaves.filter(leave => leave.employeeId === employee.employeeId).sort((a, b) => (b.createdAt || b.startDate).localeCompare(a.createdAt || a.startDate));
  const balance = balances.find(item => item.employeeId === employee.employeeId);
  const profileField = (label, field) => `<div class="personnel-detail"><span>${label}</span><strong>${employee[field] ? escapeHtml(field === "birthday" || field === "dateHired" ? formatDate(employee[field]) : employee[field]) : '<span class="personnel-not-provided">Not provided</span>'}</strong></div>`;
  const filesByCategory = category => employeeFiles.filter(file => file.category === category);
  const documentGroups = [
    ["Contracts", ["Contracts", "Employment contract", "Job offer", "Signed contract"]],
    ["Resume", ["Resume", "Resume / CV"]],
    ["Valid ID", ["Valid ID", "Government ID"]],
    ["Transcript of Records", ["Transcript of Records"]],
    ["Birth Certificate", ["Birth Certificate"]],
    ["Diploma", ["Diploma"]],
    ["Company ID", ["Company ID"]]
  ];
  const documentSections = documentGroups.map(([title, types]) => {
    const files = types.flatMap(filesByCategory);
    return `<section class="personnel-document-group"><h4>${title}</h4>${files.length ? `<div class="personnel-file-list">${personnelFileCards(files, isHr)}</div>` : `<p class="personnel-empty-category">No documents uploaded yet.</p>`}</section>`;
  }).join("");
  const currentCategories = new Set(documentGroups.flatMap(([, types]) => types));
  const previouslyUploadedFiles = employeeFiles.filter(file => !currentCategories.has(file.category));
  const previousDocumentsSection = previouslyUploadedFiles.length
    ? `<section class="personnel-document-group"><h4>Previously uploaded documents</h4><div class="personnel-file-list">${personnelFileCards(previouslyUploadedFiles, isHr)}</div></section>`
    : "";
  const tabs = `<div class="personnel-record-tabs" role="tablist" aria-label="Employee record sections">
    <button type="button" class="selected" role="tab" aria-selected="true" data-record-tab="profile">Personal & employment</button>
    <button type="button" role="tab" aria-selected="false" data-record-tab="documents">Documents <span>${employeeFiles.length}</span></button>
    <button type="button" role="tab" aria-selected="false" data-record-tab="attendance">Performance & attendance</button>
  </div>`;
  $("#content").innerHTML = `
    <div class="personnel-record-toolbar">
      ${isHr ? `<button type="button" class="btn" id="backToPersonnelDirectory">← Employee Records</button>` : ""}
      <span class="personnel-record-private">Private personnel record</span>
    </div>
    <section class="panel personnel-profile-header">
      <div class="personnel-profile-avatar" aria-hidden="true">${escapeHtml(employee.name.split(/\s+/).slice(0, 2).map(part => part[0] || "").join("").toUpperCase())}</div>
      <div class="personnel-profile-heading"><p class="eyebrow">${escapeHtml(employee.employeeId)}</p><h3>${escapeHtml(employee.name)}</h3><p>${escapeHtml(employee.position || "Position not provided")} · ${escapeHtml(employee.department || "Department not provided")}</p></div>
      <div class="personnel-profile-actions">${badge(employee.status || "Active")}${isHr ? `<button type="button" class="btn primary" id="addPersonnelDocument">+ Add document</button>` : `<button type="button" class="btn primary" id="addPersonnelDocument">+ Upload document</button>`}</div>
    </section>
    ${tabs}
    <div id="personnelRecordPanel"></div>`;
  if (isHr) $("#backToPersonnelDirectory").addEventListener("click", () => loadPage("personnel-files"));
  $("#addPersonnelDocument").addEventListener("click", () => personnelFileUploadModal(PERSONNEL_DOCUMENT_CATEGORIES, employee.employeeId));
  const panels = {
    profile: `<div class="personnel-detail-grid">
      <section class="panel personnel-section"><div class="panel-header"><h3>Personal information</h3><button type="button" class="action" data-edit-personal-details>Edit</button></div><div class="personnel-details">
        ${profileField("Full name", "name")}${profileField("Birthday", "birthday")}${profileField("Email", "email")}${profileField("Phone", "phone")}
        ${profileField("Home address", "address")}${profileField("Emergency contact", "emergencyContact")}
      </div></section>
      <section class="panel personnel-section"><div class="panel-header"><h3>Government IDs</h3><button type="button" class="action" data-edit-government-ids>Edit</button></div><div class="personnel-details">
        ${profileField("SSS", "sssNumber")}${profileField("PhilHealth", "philHealthNumber")}${profileField("Pag-IBIG", "pagIbigNumber")}${profileField("TIN", "tinNumber")}
      </div><p class="personnel-sensitive-note">Sensitive information · visible only to you and HR.</p></section>
      <section class="panel personnel-section"><div class="panel-header"><h3>Employment information</h3>${isHr ? `<button type="button" class="action" data-edit-employment>Edit</button>` : ""}</div><div class="personnel-details">
        ${profileField("Date hired", "dateHired")}${profileField("Position", "position")}${profileField("Department", "department")}${profileField("Manager", "manager")}
      </div></section>
      <section class="panel personnel-section"><div class="panel-header"><h3>Required documents</h3><button type="button" class="action" data-switch-record-tab="documents">View documents</button></div><div class="personnel-document-shortcuts">${documentGroups.map(([category, types]) => {
        const files = types.flatMap(filesByCategory);
        return `<div><span>${category}</span><strong>${files.length ? `${files.length} uploaded` : "Not uploaded"}</strong></div>`;
      }).join("")}</div></section>
    </div>`,
    documents: `<section class="panel personnel-section"><div class="panel-header"><div><h3>Required documents</h3><p>Contracts, Resume, Valid ID, Transcript of Records, Birth Certificate, Diploma, and Company ID.</p></div><button type="button" class="btn primary" data-upload-from-documents>${isHr ? "+ Add document" : "+ Upload document"}</button></div><div class="personnel-document-groups">${documentSections}${previousDocumentsSection}</div></section>
      <div class="personnel-status-help"><strong>Review status</strong><span><b>Pending review</b> — waiting for HR.</span><span><b>Accepted</b> — reviewed by HR.</span><span><b>Needs revision</b> — check HR’s note and upload a corrected copy.</span></div>`,
    attendance: `<div class="personnel-detail-grid">
      <section class="panel personnel-section"><div class="panel-header"><h3>Leave balances</h3></div>${balance ? `<div class="personnel-details">${["Vacation", "Sick", "Emergency"].map(type => `<div class="personnel-detail"><span>${type}</span><strong>${Number(balance[type.toLowerCase()]) || 0} days</strong></div>`).join("")}</div>` : `<p class="personnel-empty-category">No leave balance recorded.</p>`}</section>
      <section class="panel personnel-section"><div class="panel-header"><h3>Leave history</h3></div>${employeeLeaves.length ? `<div class="personnel-history-list">${employeeLeaves.map(leave => `<div><strong>${escapeHtml(leave.type)} leave</strong><span>${escapeHtml(formatDate(leave.startDate))} – ${escapeHtml(formatDate(leave.endDate))}</span>${badge(leave.status)}</div>`).join("")}</div>` : `<p class="personnel-empty-category">No leave requests recorded.</p>`}</section>
      <section class="panel personnel-section personnel-wide"><div class="panel-header"><h3>Attendance history</h3><span>${employeeAttendance.length} records</span></div>${employeeAttendance.length ? `<div class="personnel-history-list">${employeeAttendance.slice(0, 12).map(record => `<div><strong>${escapeHtml(formatDate(record.date))}</strong><span>${escapeHtml(record.timeIn ? formatTime(record.timeIn) : "No clock-in")} – ${escapeHtml(record.timeOut ? formatTime(record.timeOut) : "No clock-out")}</span>${badge(record.status)}</div>`).join("")}</div>` : `<p class="personnel-empty-category">No attendance records yet.</p>`}</section>
      <section class="personnel-record-notice"><strong>Overtime tracking</strong><span>Overtime is not currently recorded in the system.</span></section>
    </div>`
  };
  const panel = $("#personnelRecordPanel");
  panel.innerHTML = panels.profile;
  const selectTab = tab => {
    panel.innerHTML = panels[tab];
    $$("[data-record-tab]").forEach(button => {
      const selected = button.dataset.recordTab === tab;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-selected", String(selected));
    });
    $$("[data-switch-record-tab]").forEach(button => button.addEventListener("click", () => selectTab(button.dataset.switchRecordTab)));
    $$("[data-upload-from-documents]").forEach(button => button.addEventListener("click", () => personnelFileUploadModal(PERSONNEL_DOCUMENT_CATEGORIES, employee.employeeId)));
    $$("[data-edit-personal-details]").forEach(button => button.addEventListener("click", () => personnelProfileModal(employee, "personal", isHr)));
    $$("[data-edit-government-ids]").forEach(button => button.addEventListener("click", () => personnelProfileModal(employee, "government", isHr)));
    $$("[data-edit-employment]").forEach(button => button.addEventListener("click", () => personnelProfileModal(employee, "employment", isHr)));
    bindPersonnelFileActions();
  };
  $$("[data-record-tab]").forEach(button => button.addEventListener("click", () => selectTab(button.dataset.recordTab)));
  selectTab("profile");
}

function personnelProfileModal(employee, section, isHr) {
  const value = field => escapeHtml(employee[field] || "");
  const sections = {
    personal: {
      title: "Edit personal information",
      note: isHr ? "Government IDs and employment details are edited separately." : "Your full name and employment information are managed by HR.",
      fields: [
        ["Date of birth", "birthday", "date", 10],
        ["Email", "email", "email", 254],
        ["Phone", "phone", "tel", 40],
        ["Home address", "address", "text", 500],
        ["Emergency contact", "emergencyContact", "text", 160]
      ]
    },
    government: {
      title: "Edit government IDs",
      note: "Government ID details are sensitive and visible only to you and HR.",
      fields: [
        ["SSS", "sssNumber", "text", 80],
        ["PhilHealth", "philHealthNumber", "text", 80],
        ["Pag-IBIG", "pagIbigNumber", "text", 80],
        ["TIN", "tinNumber", "text", 80]
      ]
    },
    employment: {
      title: "Edit employment information",
      note: "Personal information and government IDs are edited separately.",
      fields: [
        ["Date hired", "dateHired", "date", 10],
        ["Position", "position", "text", 120],
        ["Department", "department", "text", 120],
        ["Manager", "manager", "text", 160],
        ["Status", "status", "status", 20]
      ]
    }
  };
  const selectedSection = sections[section];
  if (!selectedSection || (section === "employment" && !isHr)) return;
  const fields = section === "personal" && isHr
    ? [["Full name", "name", "text", 160], ...selectedSection.fields]
    : selectedSection.fields;
  const note = section === "government"
    ? "Government ID details are sensitive and visible only to you and HR."
    : selectedSection.note;
  const inputFor = ([label, name, type, maxLength]) => {
    const input = type === "status"
      ? `<select name="${name}"><option ${employee.status === "Active" ? "selected" : ""}>Active</option><option ${employee.status === "Inactive" ? "selected" : ""}>Inactive</option></select>`
      : `<input name="${name}" type="${type}" value="${value(name)}" maxlength="${maxLength}" ${name === "name" || name === "position" ? "required" : ""}>`;
    return `<label>${label}${input}</label>`;
  };
  openModal(selectedSection.title, `
    <form id="personalDetailsForm"><div class="form-grid">
      ${fields.map(inputFor).join("")}
      <p class="form-note full">${note}</p>
    </div>
    <p id="personalDetailsMessage" class="settings-message" role="status" aria-live="polite"></p>
    <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Save changes</button></div></form>`);
  $("#personalDetailsForm").addEventListener("submit", async event => {
    event.preventDefault();
    const message = $("#personalDetailsMessage");
    message.textContent = "";
    const details = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const endpoint = isHr
        ? `/api/employees/${encodeURIComponent(employee.employeeId)}/profile/${section}`
        : "/api/my-record";
      await api(endpoint, { method: "PUT", body: JSON.stringify(details) });
      closeModal();
      const sectionLabel = section === "government" ? "Government IDs" : section === "employment" ? "Employment information" : "Personal information";
      toast(`${sectionLabel} saved.`);
      await loadPage("personnel-files", isHr ? `employee:${employee.employeeId}` : "");
    } catch (error) {
      message.textContent = error.message;
    }
  });
}

const PERSONNEL_DOCUMENT_CATEGORIES = ["Contracts", "Resume", "Valid ID", "Transcript of Records", "Birth Certificate", "Diploma", "Company ID"];

function personnelFileCards(files, isHr) {
  return files.map(file => `
    <article class="personnel-file-card">
      <div class="personnel-file-icon" aria-hidden="true">${escapeHtml(file.fileName.split(".").pop().toUpperCase())}</div>
      <div class="personnel-file-info">
        <div class="personnel-file-heading"><strong>${escapeHtml(file.fileName)}</strong>${badge(file.status)}</div>
        <p>${escapeHtml(file.category)}${isHr ? ` · ${escapeHtml(file.employeeName)} (${escapeHtml(file.employeeId)})` : ""}</p>
        <small>Uploaded by ${escapeHtml(file.uploadedBy)} · ${escapeHtml(formatActivityDate(file.uploadedAt))} · ${escapeHtml(formatFileSize(file.size))}</small>
        ${file.reviewedBy ? `<small class="personnel-review-meta">Reviewed by ${escapeHtml(file.reviewedBy)} · ${escapeHtml(formatActivityDate(file.reviewedAt))}</small>` : ""}
        ${file.reviewNote ? `<p class="personnel-review-note"><strong>HR note:</strong> ${escapeHtml(file.reviewNote)}</p>` : ""}
      </div>
      <div class="personnel-file-actions">
        <button type="button" class="action" data-download-file="${escapeHtml(file.id)}">Download</button>
        ${isHr ? `<button type="button" class="action" data-review-file="${escapeHtml(file.id)}">Review</button><button type="button" class="action danger" data-delete-file="${escapeHtml(file.id)}">Delete</button>` : ""}
      </div>
    </article>`).join("") || `<p class="empty-state">No documents yet. Upload a document to start this file.</p>`;
}

function bindPersonnelFileActions() {
  $$("[data-download-file]").forEach(button => button.addEventListener("click", () => downloadPersonnelFile(button.dataset.downloadFile)));
  $$("[data-review-file]").forEach(button => button.addEventListener("click", () => reviewPersonnelFile(personnelFiles.find(file => file.id === button.dataset.reviewFile))));
  $$("[data-delete-file]").forEach(button => button.addEventListener("click", () => deletePersonnelFile(button.dataset.deleteFile)));
}

function personnelFileUploadModal(categories, selectedEmployeeId = "") {
  const employeeField = currentUser.role === "HR"
    ? `<label>Employee<select name="employeeId" required><option value="">Select employee</option>${employees.map(employee => `<option value="${escapeHtml(employee.employeeId)}" ${employee.employeeId === selectedEmployeeId ? "selected" : ""}>${escapeHtml(employee.name)}</option>`).join("")}</select></label>`
    : "";
  openModal("Upload personnel document", `
    <form id="personnelFileForm"><div class="form-grid">
      ${employeeField}
      <label>Document type<select name="category" required><option value="">Select document type</option>${categories.map(category => `<option>${escapeHtml(category)}</option>`).join("")}</select></label>
      <label class="full">Choose file<input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" required><small>PDF, JPG, or PNG · Maximum 5 MB locally; Vercel has a lower request limit</small></label>
    </div>
    <p id="personnelFileMessage" class="settings-message" role="status" aria-live="polite"></p>
    <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Upload document</button></div></form>`);
  $("#personnelFileForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const file = values.get("file");
    const message = $("#personnelFileMessage");
    message.textContent = "";
    if (!(file instanceof File) || !file.size) {
      message.textContent = "Choose a file to upload.";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      message.textContent = "Files must be 5 MB or smaller.";
      return;
    }
    const headers = {
      "Content-Type": file.type,
      "X-File-Name": encodeURIComponent(file.name),
      "X-Document-Category": values.get("category")
    };
    if (currentUser.role === "HR") headers["X-Employee-Id"] = values.get("employeeId");
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await api("/api/201-files", { method: "POST", headers, body: file });
      closeModal();
      toast(currentUser.role === "HR" ? "Document added to the employee file." : "Document uploaded for HR review.");
      await loadPage("personnel-files", currentUser.role === "HR" && selectedEmployeeId ? `employee:${selectedEmployeeId}` : "");
    } catch (error) {
      message.textContent = error.message;
      submit.disabled = false;
    }
  });
}

async function downloadPersonnelFile(id) {
  try {
    const response = await fetch(`/api/201-files/${encodeURIComponent(id)}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    if (!response.ok) {
      let payload = {};
      try { payload = await response.json(); } catch {}
      throw new Error(payload.message || "Unable to download document.");
    }
    const file = personnelFiles.find(candidate => candidate.id === id);
    const objectUrl = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = file?.fileName || "personnel-document";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  } catch (error) {
    toast(error.message);
  }
}

function reviewPersonnelFile(file) {
  if (!file || currentUser.role !== "HR") return;
  const isPdf = file.mimeType === "application/pdf";
  openModal("Review personnel document", `
    <p class="reset-password-intro"><strong>${escapeHtml(file.fileName)}</strong><br>${escapeHtml(file.employeeName)} · ${escapeHtml(file.category)}</p>
    <div id="personnelPreview" class="personnel-preview" role="region" aria-label="Document preview"><p class="personnel-preview-loading" role="status">Loading document preview…</p></div>
    <form id="personnelReviewForm"><div class="form-grid">
      <label class="full">Review decision<select name="status"><option ${file.status === "Accepted" ? "selected" : ""}>Accepted</option><option ${file.status === "Needs revision" ? "selected" : ""}>Needs revision</option></select></label>
      <label class="full">Note for employee<textarea name="reviewNote" maxlength="500" placeholder="Explain what needs to be corrected if revision is needed">${escapeHtml(file.reviewNote || "")}</textarea></label>
    </div><p id="personnelReviewMessage" class="settings-message" role="status" aria-live="polite"></p>
    <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Save review</button></div></form>`);
  $("#modal .modal-card").classList.add("personnel-review-modal");
  const previewContainer = $("#personnelPreview");
  const preview = document.createElement(isPdf ? "iframe" : "img");
  if (isPdf) {
    preview.title = `Preview of ${file.fileName}`;
  } else {
    preview.alt = `Preview of ${file.fileName}`;
  }
  previewContainer.append(preview);
  fetchPersonnelFilePreview(file, preview, previewContainer);
  $("#personnelReviewForm").addEventListener("submit", async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await api(`/api/201-files/${encodeURIComponent(file.id)}/review`, { method: "PUT", body: JSON.stringify(values) });
      closeModal();
      toast("Document review saved.");
      await loadPage("personnel-files", `employee:${file.employeeId}`);
    } catch (error) {
      $("#personnelReviewMessage").textContent = error.message;
    }
  });
}

async function fetchPersonnelFilePreview(file, preview, container) {
  try {
    const response = await fetch(`/api/201-files/${encodeURIComponent(file.id)}/preview`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    if (!response.ok) {
      let payload = {};
      try { payload = await response.json(); } catch {}
      throw new Error(payload.message || "Unable to load document preview.");
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    if (!container.isConnected) {
      URL.revokeObjectURL(objectUrl);
      return;
    }
    personnelPreviewUrl = objectUrl;
    preview.src = objectUrl;
    container.querySelector(".personnel-preview-loading")?.remove();
  } catch (error) {
    if (container.isConnected) {
      container.innerHTML = `<p class="personnel-preview-error" role="alert">${escapeHtml(error.message)}</p>`;
    }
  }
}

async function deletePersonnelFile(id) {
  const file = personnelFiles.find(candidate => candidate.id === id);
  if (!file || !confirm(`Delete ${file.fileName} from ${file.employeeName}'s personnel file?`)) return;
  try {
    const result = await api(`/api/201-files/${encodeURIComponent(id)}`, { method: "DELETE" });
    toast(result.message);
    await loadPage("personnel-files", currentUser.role === "HR" && file ? `employee:${file.employeeId}` : "");
  } catch (error) {
    toast(error.message);
  }
}

function renderSettings() {
  const theme = localStorage.getItem(themeStorageKey()) || "light";
  $("#content").innerHTML = `
    <div class="settings-grid">
      <section class="panel settings-panel">
        <div class="panel-header"><div><h3>Appearance</h3><p>Choose the theme for your workspace.</p></div></div>
        <div class="settings-options" role="group" aria-label="Color theme">
          <button type="button" class="theme-option ${theme === "light" ? "selected" : ""}" data-theme="light" aria-pressed="${theme === "light"}">
            <span class="theme-preview theme-preview-light" aria-hidden="true"><i></i><i></i><i></i></span>
            <span><strong>Light mode</strong><small>Warm, bright surfaces</small></span>
            <span class="theme-check" aria-hidden="true">✓</span>
          </button>
          <button type="button" class="theme-option ${theme === "dark" ? "selected" : ""}" data-theme="dark" aria-pressed="${theme === "dark"}">
            <span class="theme-preview theme-preview-dark" aria-hidden="true"><i></i><i></i><i></i></span>
            <span><strong>Dark mode</strong><small>Low-light workspace</small></span>
            <span class="theme-check" aria-hidden="true">✓</span>
          </button>
        </div>
      </section>
      <section class="panel settings-panel">
        <div class="panel-header"><div><h3>Change password</h3><p>Choose a password with at least 8 characters.</p></div></div>
        <form id="changePasswordForm" class="settings-form">
          <label>Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label>
          <label>New password<input name="newPassword" type="password" autocomplete="new-password" minlength="8" required></label>
          <label>Confirm new password<input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" required></label>
          <p id="passwordChangeMessage" class="settings-message" role="status" aria-live="polite"></p>
          <button class="btn primary" type="submit">Update password</button>
        </form>
      </section>
    </div>`;
  $$("[data-theme]").forEach(button => button.addEventListener("click", () => {
    const selectedTheme = button.dataset.theme;
    localStorage.setItem(themeStorageKey(), selectedTheme);
    applyTheme(selectedTheme);
    $$("[data-theme]").forEach(option => {
      const selected = option === button;
      option.classList.toggle("selected", selected);
      option.setAttribute("aria-pressed", String(selected));
    });
  }));
  $("#changePasswordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const message = $("#passwordChangeMessage");
    message.textContent = "";
    message.classList.remove("success");
    if (values.newPassword !== values.confirmPassword) {
      message.textContent = "New password and confirmation do not match.";
      return;
    }
    try {
      const result = await api("/api/change-password", { method: "POST", body: JSON.stringify(values) });
      form.reset();
      message.textContent = result.message;
      message.classList.add("success");
    } catch (error) {
      message.textContent = error.message;
    }
  });
}

async function renderDashboard() {
  const stats = await api("/api/dashboard");
  const visibleLeaves = currentUser.role === "Employee" ? leaves.filter(leave => leave.employeeId === currentUser.employeeId) : leaves;
  const visibleAttendance = currentUser.role === "Employee" ? attendance.filter(record => record.employeeId === currentUser.employeeId) : attendance;
  const visibleEmployees = currentUser.role === "Employee" ? [] : employees;
  const visibleBalances = currentUser.role === "Employee" ? balances.filter(balance => balance.employeeId === currentUser.employeeId) : balances;
  const recent = [...visibleLeaves].sort((a, b) => leaveActivityTime(b) - leaveActivityTime(a)).slice(0, 5);
  const today = localDateString();
  const todayRecords = visibleAttendance.filter(record => record.date === today);
  const clockedInToday = todayRecords.filter(record => record.timeIn && record.status !== "Absent");
  const lateToday = todayRecords.filter(record => record.status === "Late");
  const absentToday = todayRecords.filter(record => record.status === "Absent");
  const attendancePeople = records => records.map(record => `<li><strong>${escapeHtml(employeeNameFor(record.employeeId))}</strong><span>${escapeHtml(record.timeIn ? formatTime(record.timeIn) : record.status)}</span></li>`).join("") || `<li class="empty-attendance">No records</li>`;
  const activities = [
    ...visibleEmployees.filter(e => e.createdAt).map(e => ({ date: e.createdAt, text: `${e.name} was added as an employee`, type: "Employee" })),
    ...visibleAttendance.map(a => ({ date: `${a.date}T${a.timeIn || "00:00"}:00`, text: `${employeeNameFor(a.employeeId)} attendance recorded · ${a.status}`, type: "Attendance" })),
    ...visibleLeaves.map(l => ({
      date: l.reviewedAt || l.approvedAt || l.createdAt,
      text: l.reviewedAt || l.approvedAt
        ? `${l.employeeName}'s ${l.type.toLowerCase()} leave was ${l.status.toLowerCase()}`
        : `${l.employeeName} submitted a ${l.type.toLowerCase()} leave request`,
      type: "Leave"
    })).filter(item => item.date)
  ].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 6);
  $("#content").innerHTML = `
    <div class="stats">
      <button class="stat stat-link" data-nav="employees" data-filter="active"><span class="stat-label">Active employees</span><strong class="stat-value">${stats.employees}</strong><span class="stat-detail">View active workforce</span></button>
      <button class="stat stat-link" data-nav="attendance" data-filter="today"><span class="stat-label">Today’s attendance</span><strong class="stat-value">${stats.todayAttendance}</strong><span class="stat-detail">${stats.todayLate} late · ${stats.todayAbsent} absent · View today</span></button>
      <button class="stat stat-link" data-nav="leaves" data-filter="Pending"><span class="stat-label">Pending leaves</span><strong class="stat-value">${stats.pendingLeaves}</strong><span class="stat-detail">Open requests to review</span></button>
      <button class="stat stat-link" data-nav="leaves" data-filter="Approved"><span class="stat-label">Approved leaves</span><strong class="stat-value">${stats.approvedLeaves}</strong><span class="stat-detail">View approved requests</span></button>
    </div>
    <div class="grid-2">
      <div class="panel"><div class="panel-header"><h3>Recent leave requests</h3><button class="btn" data-nav="leaves">View all</button></div>
        <table><thead><tr><th>Employee</th><th>Type</th><th>Status</th></tr></thead><tbody>${recent.map(l => `<tr><td>${escapeHtml(l.employeeName)}</td><td>${escapeHtml(l.type)}</td><td>${badge(l.status)}</td></tr>`).join("") || `<tr><td colspan="3">No leave requests.</td></tr>`}</tbody></table>
      </div>
      <div class="panel"><div class="panel-header"><h3>Leave balances</h3></div>${visibleBalances.slice(0, 5).map(b => `<div class="balance-card"><span>${escapeHtml(b.employeeId)}</span><span><strong>${b.vacation}</strong> vacation / <strong>${b.sick}</strong> sick</span></div>`).join("")}</div>
    </div>`;
  $("#content").insertAdjacentHTML("beforeend", `
    <div class="panel today-panel">
      <div class="panel-header"><h3>Today at a glance</h3><span class="stat-detail">${escapeHtml(new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(new Date()))}</span></div>
      <div class="today-attendance-grid">
        <section><h4>Clocked in (${clockedInToday.length})</h4><ul>${attendancePeople(clockedInToday)}</ul></section>
        <section><h4>Late (${lateToday.length})</h4><ul>${attendancePeople(lateToday)}</ul></section>
        <section><h4>Marked absent (${absentToday.length})</h4><ul>${attendancePeople(absentToday)}</ul></section>
      </div>
    </div>
    <div class="panel activity-panel">
      <div class="panel-header"><h3>Recent activity</h3><span class="stat-detail">Latest recorded changes</span></div>
      <div class="activity-list">${activities.map(item => `<div class="activity-item"><span class="activity-type">${escapeHtml(item.type)}</span><span class="activity-description">${escapeHtml(item.text)}</span><time>${escapeHtml(formatActivityDate(item.date))}</time></div>`).join("") || `<p class="empty-state">New employee, attendance, and leave activity will appear here.</p>`}</div>
    </div>`);
  bindNavButtons();
}

function employeeNameFor(id) {
  return employees.find(employee => employee.employeeId === id)?.name || id;
}

function formatActivityDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

function leaveActivityTime(leave) {
  const date = leave.createdAt || leave.reviewedAt || leave.approvedAt || leave.startDate;
  const timestamp = new Date(date).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function renderEmployees(initialFilter = "") {
  const departments = [...new Set(employees.map(e => e.department).filter(Boolean))].sort();
  $("#content").innerHTML = `
    <div class="panel"><div class="panel-header"><h3>Employee records</h3><div class="toolbar"><input id="employeeSearch" placeholder="Search employees..."><select id="employeeDepartment"><option value="">All departments</option>${departments.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("")}</select><select id="employeeStatus"><option value="">All statuses</option><option>Active</option><option>Inactive</option></select><button class="btn primary" id="addEmployee">+ Add employee</button></div></div>
    <table><thead><tr><th>Employee ID</th><th>Name</th><th>Position</th><th>Department</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody id="employeeRows">${employeeRows(employees)}</tbody></table></div>`;
  if (initialFilter === "active") $("#employeeStatus").value = "Active";
  if (initialFilter.startsWith("employee:")) $("#employeeSearch").value = initialFilter.slice("employee:".length);
  const filterEmployees = () => {
    const term = $("#employeeSearch").value.toLowerCase();
    const department = $("#employeeDepartment").value;
    const status = $("#employeeStatus").value;
    const filtered = employees.filter(emp =>
      Object.values(emp).join(" ").toLowerCase().includes(term) &&
      (!department || emp.department === department) &&
      (!status || emp.status === status)
    );
    $("#employeeRows").innerHTML = employeeRows(filtered);
    bindEmployeeActions();
  };
  $("#employeeSearch").addEventListener("input", filterEmployees);
  $("#employeeDepartment").addEventListener("change", filterEmployees);
  $("#employeeStatus").addEventListener("change", filterEmployees);
  $("#addEmployee").addEventListener("click", () => employeeModal());
  filterEmployees();
}

function employeeRows(items) {
  return items.map(e => {
    const accountDetails = currentUser.role === "HR"
      ? `<br><span style="color:var(--muted)">${e.hasAccount ? `Login ID: ${escapeHtml(e.employeeId)}` : "No login account — edit to set up"}</span>`
      : "";
    const resetPasswordAction = currentUser.role === "HR" && e.hasAccount
      ? `<button class="action" data-reset-password="${escapeHtml(e.employeeId)}">Reset password</button>`
      : "";
    return `<tr><td>${escapeHtml(e.employeeId)}</td><td><strong>${escapeHtml(e.name)}</strong><br><span style="color:var(--muted)">${escapeHtml(e.email)}</span>${accountDetails}</td><td>${escapeHtml(e.position)}</td><td>${escapeHtml(e.department)}</td><td>${badge(e.status)}</td><td><button class="action" data-personnel-employee="${escapeHtml(e.employeeId)}">Employee Records</button><button class="action" data-edit="${escapeHtml(e.employeeId)}">Edit</button>${resetPasswordAction}<button class="action danger" data-delete="${escapeHtml(e.employeeId)}">Delete</button></td></tr>`;
  }).join("") || `<tr><td colspan="6">No employees found.</td></tr>`;
}

function bindEmployeeActions() {
  $$("[data-personnel-employee]").forEach(btn => btn.addEventListener("click", () => loadPage("personnel-files", `employee:${btn.dataset.personnelEmployee}`)));
  $$("[data-edit]").forEach(btn => btn.addEventListener("click", () => employeeModal(employees.find(e => e.employeeId === btn.dataset.edit))));
  $$("[data-reset-password]").forEach(btn => btn.addEventListener("click", () => resetEmployeePassword(employees.find(e => e.employeeId === btn.dataset.resetPassword))));
  $$("[data-delete]").forEach(btn => btn.addEventListener("click", () => deleteEmployee(btn.dataset.delete)));
}

function resetEmployeePassword(employee) {
  if (!employee) return;
  openModal("Reset employee password", `
    <p class="reset-password-intro">Set a new password for <strong>${escapeHtml(employee.name)}</strong> (${escapeHtml(employee.employeeId)}). Share it with the employee securely; they can change it in Settings after signing in.</p>
    <form id="resetEmployeePasswordForm">
      <label class="reset-password-label">New password<input name="newPassword" type="password" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters"></label>
      <label class="reset-password-label">Confirm new password<input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" required></label>
      <p id="resetPasswordMessage" class="settings-message" role="status" aria-live="polite"></p>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Reset password</button></div>
    </form>`);
  $("#resetEmployeePasswordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const message = $("#resetPasswordMessage");
    message.textContent = "";
    if (values.newPassword !== values.confirmPassword) {
      message.textContent = "New password and confirmation do not match.";
      return;
    }
    try {
      const result = await api(`/api/employees/${encodeURIComponent(employee.employeeId)}/reset-password`, {
        method: "POST",
        body: JSON.stringify(values)
      });
      closeModal();
      toast(result.message);
    } catch (error) {
      message.textContent = error.message;
    }
  });
}

function employeeModal(employee = null) {
  const value = key => escapeHtml(employee?.[key] || "");
  openModal(employee ? "Edit employee" : "Add employee", `
    <form id="employeeForm"><div class="form-grid">
      <label>Employee ID<input name="employeeId" ${employee ? "readonly" : ""} value="${value("employeeId")}" placeholder="EMP-004"></label>
      <label>Full name<input name="name" value="${value("name")}" required></label>
      <label>Email<input name="email" type="email" value="${value("email")}"></label>
      <label>Phone<input name="phone" value="${value("phone")}"></label>
      <label>Position<input name="position" value="${value("position")}" required></label>
      <label>Department<input name="department" value="${value("department")}"></label>
      <label>Status<select name="status"><option ${employee?.status === "Active" ? "selected" : ""}>Active</option><option ${employee?.status === "Inactive" ? "selected" : ""}>Inactive</option></select></label>
      <label>Date hired<input name="dateHired" type="date" value="${value("dateHired")}"></label>
      <label>Date of birth<input name="birthday" type="date" value="${value("birthday")}"></label>
      <label>Manager<input name="manager" value="${value("manager")}"></label>
      <label class="full">Home address<input name="address" value="${value("address")}"></label>
      <label class="full">Emergency contact<input name="emergencyContact" value="${value("emergencyContact")}"></label>
      <label>SSS number<input name="sssNumber" value="${value("sssNumber")}"></label>
      <label>PhilHealth number<input name="philHealthNumber" value="${value("philHealthNumber")}"></label>
      <label>Pag-IBIG number<input name="pagIbigNumber" value="${value("pagIbigNumber")}"></label>
      <label>TIN<input name="tinNumber" value="${value("tinNumber")}"></label>
      <label>${employee?.hasAccount ? "Reset password (optional)" : "Initial password"}<input name="accountPassword" type="password" autocomplete="new-password" minlength="8" ${employee?.hasAccount ? "" : "required"} placeholder="${employee?.hasAccount ? "Leave blank to keep current" : "At least 8 characters"}"></label>
      <p class="form-note full">The Employee ID is also the login ID. Employees use it with this password to clock in and sign in to the HRIS.</p>
    </div><div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">${employee ? "Save changes" : "Add employee"}</button></div></form>`);
  $("#employeeForm").addEventListener("submit", async event => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.target));
    try {
      await api(employee ? `/api/employees/${encodeURIComponent(employee.employeeId)}` : "/api/employees", { method: employee ? "PUT" : "POST", body: JSON.stringify(body) });
      closeModal();
      toast(employee ? (employee.hasAccount ? "Employee updated." : "Employee account created.") : "Employee and login account created.");
      await loadPage(employee ? "personnel-files" : "employees", employee ? `employee:${employee.employeeId}` : "");
    } catch (error) { toast(error.message); }
  });
}

async function deleteEmployee(id) {
  const employee = employees.find(item => item.employeeId === id);
  if (!employee) return;
  openModal("Delete employee?", `
    <div class="delete-confirmation">
      <p>Are you sure you want to permanently delete <strong>${escapeHtml(employee.name)}</strong> (${escapeHtml(employee.employeeId)})?</p>
      <div class="delete-impact">
        <strong>This will permanently remove:</strong>
        <ul>
          <li>The employee profile and any linked login account</li>
          <li>The employee's leave balance</li>
          <li>All personnel documents and their uploaded files</li>
        </ul>
      </div>
      <p class="delete-history-note">Historical attendance records and leave requests will be retained.</p>
      <p id="employeeDeleteMessage" class="settings-message" role="status" aria-live="polite"></p>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn delete-confirm" id="confirmEmployeeDelete">Delete employee</button></div>
    </div>`);
  $("#confirmEmployeeDelete").addEventListener("click", async event => {
    const button = event.currentTarget;
    const message = $("#employeeDeleteMessage");
    button.disabled = true;
    button.textContent = "Deleting…";
    message.textContent = "";
    try {
      await api(`/api/employees/${encodeURIComponent(id)}`, { method: "DELETE" });
      closeModal();
      toast("Employee deleted.");
      await loadPage("employees");
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false;
      button.textContent = "Delete employee";
    }
  });
}

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatTime(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time || "");
  if (!match) return time || "—";
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

function formatDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!match) return value || "";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" }).format(date);
}

function renderAttendance(initialFilter = "") {
  const canRecord = ["HR", "Employee"].includes(currentUser.role);
  const isEmployee = currentUser.role === "Employee";
  const today = localDateString();
  const selectedDate = initialFilter.startsWith("date:") ? initialFilter.slice("date:".length) : "";
  const fromDate = selectedDate || (initialFilter === "today" ? today : `${today.slice(0, 7)}-01`);
  const toDate = selectedDate || today;
  $("#content").innerHTML = `
    <div class="panel"><div class="panel-header"><h3>Attendance records</h3><div class="toolbar"><label class="filter-label">From<input id="attendanceFrom" type="date" value="${fromDate}"></label><label class="filter-label">To<input id="attendanceTo" type="date" value="${toDate}"></label>${isEmployee ? "" : `<select id="attendanceEmployee"><option value="">All employees</option>${employeeOptions()}</select>`}<button class="btn" id="clearAttendanceFilters">Clear filters</button>${canRecord ? '<button class="btn primary" id="addAttendance">+ Record attendance</button>' : ""}</div></div>
    <div class="attendance-summary" id="attendanceSummary"></div>
    <table><thead><tr><th>Employee</th><th>Date</th><th>Shift</th><th>Time in</th><th>Time out</th><th>Minutes late</th><th>Status</th></tr></thead><tbody id="attendanceRows">${attendanceRows(attendance)}</tbody></table></div>`;
  const applyFilters = () => {
    const from = $("#attendanceFrom").value;
    const to = $("#attendanceTo").value;
    const employeeId = isEmployee ? currentUser.employeeId : $("#attendanceEmployee").value;
    const filtered = attendance.filter(record =>
      (!from || record.date >= from) &&
      (!to || record.date <= to) &&
      (!employeeId || record.employeeId === employeeId)
    );
    const counts = ["Present", "Late", "Absent", "Undertime"].map(status => `${status}: ${filtered.filter(record => record.status === status).length}`);
    const totalLate = filtered.reduce((sum, record) => sum + attendanceMinutesLate(record), 0);
    $("#attendanceSummary").innerHTML = `<span>${filtered.length} record${filtered.length === 1 ? "" : "s"}</span><span>Total minutes late: ${totalLate}</span>${counts.map(count => `<span>${escapeHtml(count)}</span>`).join("")}`;
    $("#attendanceRows").innerHTML = attendanceRows(filtered);
  };
  $("#attendanceFrom").addEventListener("change", applyFilters);
  $("#attendanceTo").addEventListener("change", applyFilters);
  $("#attendanceEmployee")?.addEventListener("change", applyFilters);
  $("#clearAttendanceFilters").addEventListener("click", () => {
    $("#attendanceFrom").value = "";
    $("#attendanceTo").value = "";
    if (!isEmployee) $("#attendanceEmployee").value = "";
    applyFilters();
  });
  applyFilters();
  $("#addAttendance")?.addEventListener("click", () => attendanceModal());
}

function attendanceMinutesLate(record) {
  const match = /^(\d{2}):(\d{2})$/.exec(record.timeIn || "");
  if (!match) return 0;
  const minutes = (Number(match[1]) * 60) + Number(match[2]);
  return Math.max(0, minutes - (8 * 60) - 10);
}

function attendanceRows(items) {
  return items.map(a => `<tr><td><strong>${escapeHtml(a.employeeId)}</strong></td><td>${escapeHtml(formatDate(a.date))}</td><td>${escapeHtml(a.shift)}</td><td>${escapeHtml(formatTime(a.timeIn))}</td><td>${escapeHtml(formatTime(a.timeOut))}</td><td>${attendanceMinutesLate(a)} min</td><td>${badge(a.status)}</td></tr>`).join("") || `<tr><td colspan="7">No attendance records found.</td></tr>`;
}

function attendanceModal() {
  openModal("Record attendance", `<form id="attendanceForm"><div class="form-grid">
    ${currentUser.role === "Employee" ? "" : `<label>Employee<select name="employeeId" required><option value="">Select employee</option>${employeeOptions()}</select></label>`}
    <label>Date<input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" required></label>
    <label>Shift<select name="shift"><option>Morning</option><option>Midshift</option><option>Night</option></select></label>
    <label>Status<select name="status"><option>Present</option><option>Late</option><option>Absent</option><option>Undertime</option></select></label>
    <label>Time in<input name="timeIn" type="time"></label><label>Time out<input name="timeOut" type="time"></label>
    <label class="full">Notes<textarea name="notes"></textarea></label>
  </div><div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Save record</button></div></form>`);
  $("#attendanceForm").addEventListener("submit", async event => {
    event.preventDefault();
    try { await api("/api/attendance", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.target))) }); closeModal(); toast("Attendance recorded."); await loadPage("attendance"); } catch (error) { toast(error.message); }
  });
}

function renderMessages() {
  const isEmployee = currentUser.role === "Employee";
  $("#content").innerHTML = `
    ${isEmployee ? `<div class="panel urgent-compose"><div class="panel-header"><h3>Send an urgent message</h3></div><form id="urgentMessageForm" class="urgent-message-form">
      <label>Subject<input name="subject" maxlength="100" required placeholder="What do you need help with?"></label>
      <label>Message<textarea name="message" maxlength="1000" required placeholder="Describe your urgent request"></textarea></label>
      <button type="submit" class="btn primary">Send to HR</button>
    </form></div>` : ""}
    <div class="panel"><div class="panel-header"><h3>${isEmployee ? "My messages" : "Employee messages"}</h3><span class="stat-detail">${messages.length} ${messages.length === 1 ? "message" : "messages"}</span></div>
      <div class="urgent-message-list">${messages.map(message => `
        <article class="urgent-message-card">
          <div class="urgent-message-heading"><div><strong>${escapeHtml(message.subject)}</strong><span>${escapeHtml(message.employeeName || message.employeeId)} · ${escapeHtml(formatActivityDate(message.createdAt))}</span></div>${badge(message.status)}</div>
          <p>${escapeHtml(message.message)}</p>
          ${message.reply ? `<div class="urgent-message-reply"><strong>HR reply${message.repliedBy ? ` · ${escapeHtml(message.repliedBy)}` : ""}</strong><p>${escapeHtml(message.reply)}</p><small>${escapeHtml(formatActivityDate(message.repliedAt))}</small></div>` : ""}
          ${currentUser.role === "HR" && !message.reply ? `<form class="urgent-reply-form" data-reply-message="${escapeHtml(message.id)}"><label>Reply<textarea name="reply" maxlength="1000" required placeholder="Write a response"></textarea></label><button type="submit" class="btn primary">Send reply</button></form>` : ""}
        </article>`).join("") || `<p class="urgent-message-empty">No urgent messages yet.</p>`}</div>
    </div>`;

  $("#urgentMessageForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      await api("/api/messages", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      toast("Urgent message sent to HR.");
      await loadPage("messages");
    } catch (error) {
      toast(error.message);
      button.disabled = false;
    }
  });
  $$(".urgent-reply-form").forEach(form => form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      await api(`/api/messages/${encodeURIComponent(form.dataset.replyMessage)}/reply`, { method: "PUT", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      toast("Reply sent.");
      await loadPage("messages");
    } catch (error) {
      toast(error.message);
      button.disabled = false;
    }
  }));
}

function renderLeaves(initialFilter = "") {
  const isManager = currentUser.role === "HR";
  const sortedLeaves = [...leaves].sort((a, b) => {
    if (a.status === "Pending" && b.status !== "Pending") return -1;
    if (b.status === "Pending" && a.status !== "Pending") return 1;
    return leaveActivityTime(b) - leaveActivityTime(a);
  });
  $("#content").innerHTML = `
    <div class="grid-2"><div class="panel"><div class="panel-header"><h3>Leave requests</h3><div class="toolbar"><select id="leaveStatus"><option value="">All statuses</option><option>Pending</option><option>Approved</option><option>Rejected</option></select><button class="btn primary" id="addLeave">+ New request</button></div></div>
      ${isManager && leaves.some(l => l.status === "Pending") ? `<div class="pending-callout">${leaves.filter(l => l.status === "Pending").length} request${leaves.filter(l => l.status === "Pending").length === 1 ? "" : "s"} need review. Pending requests are shown first.</div>` : ""}
      <table><thead><tr><th>Employee</th><th>Type</th><th>Dates</th><th>Status</th><th>Decision history</th><th>Actions</th></tr></thead><tbody id="leaveRows">${leaveRows(sortedLeaves)}</tbody></table></div>
      <div class="panel"><div class="panel-header"><h3>Leave balances</h3></div>${balances.map(b => `<div class="balance-card"><div><strong style="display:block;font-size:14px">${escapeHtml(b.employeeId)}</strong><span style="font-size:12px;color:var(--muted)">Available days</span></div><span><strong>${b.vacation}</strong> V &nbsp; <strong>${b.sick}</strong> S &nbsp; <strong>${b.emergency}</strong> E</span></div>`).join("")}</div></div>`;
  $("#leaveStatus").value = initialFilter;
  const filterLeaves = () => {
    const status = $("#leaveStatus").value;
    const filtered = sortedLeaves.filter(leave => !status || leave.status === status);
    $("#leaveRows").innerHTML = leaveRows(filtered);
    bindLeaveActions();
  };
  $("#leaveStatus").addEventListener("change", filterLeaves);
  filterLeaves();
  $("#addLeave").addEventListener("click", () => leaveModal());
}

function leaveRows(items) {
  return items.map(l => {
    const actions = l.status === "Pending" && currentUser.role === "HR" ? `<button class="action" data-approve="${l.id}">Approve</button><button class="action danger" data-reject="${l.id}">Reject</button>` : "—";
    const decision = l.reviewedBy
      ? `${escapeHtml(l.status)} by ${escapeHtml(l.reviewedBy)}<br><span class="decision-date">${escapeHtml(formatActivityDate(l.reviewedAt || l.approvedAt))}</span>`
      : l.status === "Pending" ? "Awaiting review" : "No reviewer details";
    return `<tr><td><strong>${escapeHtml(l.employeeName)}</strong></td><td>${escapeHtml(l.type)}</td><td>${escapeHtml(formatDate(l.startDate))}<br><span style="color:var(--muted)">to ${escapeHtml(formatDate(l.endDate))}</span></td><td>${badge(l.status)}</td><td>${decision}</td><td>${actions}</td></tr>`;
  }).join("") || `<tr><td colspan="6">No leave requests match this status.</td></tr>`;
}

function bindLeaveActions() {
  $$("[data-approve]").forEach(btn => btn.addEventListener("click", () => updateLeave(btn.dataset.approve, "Approved")));
  $$("[data-reject]").forEach(btn => btn.addEventListener("click", () => updateLeave(btn.dataset.reject, "Rejected")));
}

async function updateLeave(id, status) {
  try { await api(`/api/leaves/${encodeURIComponent(id)}/status`, { method: "PUT", body: JSON.stringify({ status }) }); toast(`Leave request ${status.toLowerCase()}.`); await loadPage("leaves"); } catch (error) { toast(error.message); }
}

function leaveModal() {
  openModal("Submit leave request", `<form id="leaveForm"><div class="form-grid">
    ${currentUser.role === "Employee" ? "" : `<label>Employee<select name="employeeId" required><option value="">Select employee</option>${employeeOptions()}</select></label>`}
    <label>Leave type<select name="type"><option>Vacation</option><option>Sick</option><option>Emergency</option></select></label>
    <label>Start date<input name="startDate" type="date" required></label><label>End date<input name="endDate" type="date" required></label>
    <label class="full">Reason<textarea name="reason" required></textarea></label>
  </div><div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Submit request</button></div></form>`);
  $("#leaveForm").addEventListener("submit", async event => {
    event.preventDefault();
    try { await api("/api/leaves", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.target))) }); closeModal(); toast("Leave request submitted."); await loadPage("leaves"); } catch (error) { toast(error.message); }
  });
}

function renderReports(initialFilter = "") {
  const today = localDateString();
  const departments = [...new Set(employees.map(e => e.department).filter(Boolean))].sort();
  $("#content").innerHTML = `
    <div class="panel report-filters"><div class="panel-header"><h3>Report filters</h3><div class="toolbar">
      <label class="filter-label">From<input id="reportFrom" type="date" value="${initialFilter === "today" ? today : `${today.slice(0, 7)}-01`}"></label>
      <label class="filter-label">To<input id="reportTo" type="date" value="${today}"></label>
      <select id="reportDepartment"><option value="">All departments</option>${departments.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("")}</select>
      <button class="btn" id="clearReportFilters">Clear filters</button>
      <button class="btn primary" id="printReport">Print report</button>
    </div></div></div>
    <div class="grid-2">
      <div class="panel"><div class="panel-header"><h3>Attendance summary</h3></div><div id="attendanceReport"></div></div>
      <div class="panel"><div class="panel-header"><h3>Leave summary</h3></div><div id="leaveReport"></div></div>
    </div>`;
  const applyFilters = () => {
    const from = $("#reportFrom").value;
    const to = $("#reportTo").value;
    const department = $("#reportDepartment").value;
    const inDepartment = employeeId => !department || employees.find(employee => employee.employeeId === employeeId)?.department === department;
    const filteredAttendance = attendance.filter(record =>
      (!from || record.date >= from) && (!to || record.date <= to) && inDepartment(record.employeeId)
    );
    const filteredLeaves = leaves.filter(leave =>
      (!from || leave.endDate >= from) && (!to || leave.startDate <= to) && inDepartment(leave.employeeId)
    );
    const statuses = ["Present", "Late", "Absent", "Undertime"].map(status => ({ status, count: filteredAttendance.filter(record => record.status === status).length }));
    const leaveStatus = ["Pending", "Approved", "Rejected"].map(status => ({ status, count: filteredLeaves.filter(leave => leave.status === status).length }));
    $("#attendanceReport").innerHTML = `<p class="report-total">${filteredAttendance.length} attendance record${filteredAttendance.length === 1 ? "" : "s"}</p>${statuses.map(s => `<div class="balance-card"><span>${s.status}</span><strong>${s.count}</strong></div>`).join("")}`;
    $("#leaveReport").innerHTML = `<p class="report-total">${filteredLeaves.length} leave request${filteredLeaves.length === 1 ? "" : "s"}</p>${leaveStatus.map(s => `<div class="balance-card"><span>${s.status}</span><strong>${s.count}</strong></div>`).join("")}`;
  };
  $("#reportFrom").addEventListener("change", applyFilters);
  $("#reportTo").addEventListener("change", applyFilters);
  $("#reportDepartment").addEventListener("change", applyFilters);
  $("#clearReportFilters").addEventListener("click", () => {
    $("#reportFrom").value = "";
    $("#reportTo").value = "";
    $("#reportDepartment").value = "";
    applyFilters();
  });
  applyFilters();
  $("#printReport").addEventListener("click", () => window.print());
}

function openModal(title, content) {
  releasePersonnelPreview();
  $("#modal").innerHTML = `<div class="modal-card"><div class="modal-header"><h3>${escapeHtml(title)}</h3><button class="close" data-close aria-label="Close">×</button></div>${content}</div>`;
  $("#modal").classList.remove("hidden");
  $$("[data-close]").forEach(btn => btn.addEventListener("click", closeModal));
}

function releasePersonnelPreview() {
  if (!personnelPreviewUrl) return;
  URL.revokeObjectURL(personnelPreviewUrl);
  personnelPreviewUrl = "";
}

function closeModal() { releasePersonnelPreview(); $("#modal").classList.add("hidden"); $("#modal").innerHTML = ""; }

function bindNavButtons() {
  $$("[data-nav]").forEach(btn => btn.addEventListener("click", () => loadPage(btn.dataset.nav, btn.dataset.filter || "")));
}

$("#loginForm").addEventListener("submit", event => { event.preventDefault(); login($("#username").value.trim(), $("#password").value); });
$("#forgotPassword").addEventListener("click", () => {
  openModal("Forgot password?", `
    <div class="forgot-password-help">
      <p>If you’re using an employee account, contact HR and ask them to reset your password. HR can do this from <strong>Employees → Reset password</strong>.</p>
      <p>If you’re using an HR account, contact your system administrator for help.</p>
      <p>After your password is reset, sign in with the new password and update it from <strong>Settings</strong>.</p>
    </div>
    <div class="modal-actions forgot-password-actions"><button type="button" class="btn primary" data-close>Got it</button></div>`);
});
$$("[data-password-toggle]").forEach(button => button.addEventListener("click", () => {
  const input = document.getElementById(button.dataset.passwordToggle);
  const showPassword = input.type === "password";
  input.type = showPassword ? "text" : "password";
  button.setAttribute("aria-label", showPassword ? "Hide password" : "Show password");
  button.setAttribute("aria-pressed", String(showPassword));
  button.querySelectorAll("svg").forEach((icon, index) => { icon.hidden = index === Number(showPassword); });
}));
$("#notificationBell").addEventListener("click", () => {
  const panel = $("#notificationPanel");
  const isOpen = panel.classList.toggle("hidden") === false;
  $("#notificationBell").setAttribute("aria-expanded", String(isOpen));
});
$("#notificationList").addEventListener("click", async event => {
  const item = event.target.closest("[data-notification-id]");
  if (item) {
    event.stopPropagation();
    const notification = notifications.find(candidate => candidate.id === item.dataset.notificationId);
    if (!notification) return;
    markNotificationRead(notification.id);
    $("#notificationPanel").classList.add("hidden");
    $("#notificationBell").setAttribute("aria-expanded", "false");
    try {
      await loadPage(notification.page, notification.filter);
    } catch (error) {
      toast(`Could not open the notification: ${error.message}`);
    }
  }
});
$("#markAllNotificationsRead").addEventListener("click", () => {
  notifications.forEach(notification => readNotificationIds.add(notification.id));
  localStorage.setItem(notificationStorageKey(), [...readNotificationIds].join(","));
  renderNotifications();
});
document.addEventListener("click", event => {
  if (!event.target.closest(".notification-wrap")) {
    $("#notificationPanel").classList.add("hidden");
    $("#notificationBell").setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("#notificationPanel").classList.contains("hidden")) {
    $("#notificationPanel").classList.add("hidden");
    $("#notificationBell").setAttribute("aria-expanded", "false");
    $("#notificationBell").focus();
  }
});
$$("[data-login]").forEach(btn => btn.addEventListener("click", () => login(btn.dataset.login === "employee" ? "EMP-001" : btn.dataset.login, btn.dataset.password)));
$$("[data-entry-target]").forEach(control => control.addEventListener("click", event => {
  event.preventDefault();
  setEntryPanel(control.dataset.entryTarget);
}));
$$("[data-clock-action]").forEach(btn => btn.addEventListener("click", () => {
  selectedClockAction = btn.dataset.clockAction;
  $$("[data-clock-action]").forEach(choice => {
    const selected = choice === btn;
    choice.classList.toggle("selected", selected);
    choice.setAttribute("aria-pressed", String(selected));
  });
  $("#clockSubmit").textContent = selectedClockAction === "in" ? "Clock in" : "Clock out";
  $("#clockError").textContent = "";
}));
$("#clockForm").addEventListener("submit", submitClockAction);
$("#logout").addEventListener("click", async () => { try { await api("/api/logout", { method: "POST" }); } catch {} token = null; localStorage.removeItem("kldhj_token"); applyTheme("light"); $("#app").classList.add("hidden"); $("#entryScreen").classList.remove("hidden"); $("#loginError").textContent = ""; setEntryPanel("clock"); });
$$(".nav-item").forEach(btn => btn.addEventListener("click", () => loadPage(btn.dataset.page)));
$("#modal").addEventListener("click", event => { if (event.target === $("#modal")) closeModal(); });

setEntryPanel("clock");
updateLiveClock();
setInterval(updateLiveClock, 1000);
if (token) openApp().catch(() => { token = null; localStorage.removeItem("kldhj_token"); });

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'smartstock.db');
const db = new DatabaseSync(dbPath);

db.exec('PRAGMA foreign_keys = ON;');

function getLocalDateStr(d = new Date()) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return getLocalDateStr(dt);
}

const SHIFT_CONFIG = {
  Morning: { startMin: 9 * 60, endMin: 17 * 60, defaultIn: '09:00', defaultOut: '17:00' },
  Evening: { startMin: 14 * 60, endMin: 22 * 60, defaultIn: '14:00', defaultOut: '22:00' },
  Night: { startMin: 22 * 60, endMin: 6 * 60, defaultIn: '22:00', defaultOut: '06:00' }
};

function parseTimeToMins(t) {
  if (!t || !/^\d{2}:\d{2}$/.test(t)) return null;
  const [hh, mm] = t.split(':').map(Number);
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

function computeTimingMetrics(shift, status, checkIn, checkOut, manualWorkingHours, manualOvertimeHours) {
  if (status !== 'present') {
    return {
      checkIn: null,
      checkOut: null,
      workingHours: 0,
      overtimeHours: 0,
      isLate: 0,
      isEarlyLeave: 0
    };
  }

  const cfg = SHIFT_CONFIG[shift] || SHIFT_CONFIG.Morning;
  const finalIn = checkIn || cfg.defaultIn;
  const finalOut = checkOut || cfg.defaultOut;

  const inMins = parseTimeToMins(finalIn);
  const outMins = parseTimeToMins(finalOut);

  let isLate = 0;
  let isEarlyLeave = 0;
  let workingHours = typeof manualWorkingHours === 'number' && !Number.isNaN(manualWorkingHours) ? manualWorkingHours : 8;

  if (inMins !== null && outMins !== null) {
    let durationMins = outMins - inMins;
    if (durationMins < 0) durationMins += 24 * 60; // overnight shift
    workingHours = Number((durationMins / 60).toFixed(2));

    // Late if > 10 mins after shift start
    let inDiff = inMins - cfg.startMin;
    if (shift === 'Night' && inMins < 12 * 60) inDiff += 24 * 60;
    if (inDiff > 10) isLate = 1;

    // Early leave if > 10 mins before shift end
    let outDiff = cfg.endMin - outMins;
    if (shift === 'Night' && outMins > 12 * 60) outDiff += 24 * 60;
    if (outDiff > 10) isEarlyLeave = 1;
  }

  let overtimeHours = Number(manualOvertimeHours || 0);
  if (Number.isNaN(overtimeHours) || overtimeHours < 0) overtimeHours = 0;
  if (overtimeHours === 0 && workingHours > 8) {
    overtimeHours = Number((workingHours - 8).toFixed(2));
  }

  return {
    checkIn: finalIn,
    checkOut: finalOut,
    workingHours,
    overtimeHours,
    isLate,
    isEarlyLeave
  };
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      department TEXT NOT NULL DEFAULT 'Kitchen',
      shift TEXT NOT NULL DEFAULT 'Morning',
      base_salary REAL NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id TEXT NOT NULL,
      date TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('present', 'absent', 'absent_informed')),
      check_in TEXT,
      check_out TEXT,
      working_hours REAL NOT NULL DEFAULT 0,
      overtime_hours REAL NOT NULL DEFAULT 0,
      is_late INTEGER NOT NULL DEFAULT 0,
      is_early_leave INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(employee_id, date),
      FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS revenue_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      table_name TEXT,
      total REAL NOT NULL,
      labor_cost REAL NOT NULL DEFAULT 0,
      items_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(date);
    CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON attendance_records(employee_id, date);
    CREATE INDEX IF NOT EXISTS idx_revenue_date ON revenue_logs(date);
  `);
}

function seedIfEmpty() {
  const empCount = db.prepare('SELECT COUNT(*) AS cnt FROM employees').get().cnt;
  if (empCount === 0) {
    const now = new Date().toISOString();
    const initialEmployees = [
      { id: 'e1', name: 'John Doe', role: 'Chef', department: 'Kitchen', shift: 'Morning', base_salary: 30000 },
      { id: 'e2', name: 'Jane Smith', role: 'Waiter', department: 'Service', shift: 'Morning', base_salary: 15000 },
      { id: 'e3', name: 'Alice Cook', role: 'Sous Chef', department: 'Kitchen', shift: 'Evening', base_salary: 22000 },
      { id: 'e4', name: 'Bob Martin', role: 'Cashier', department: 'Front Desk', shift: 'Morning', base_salary: 18000 },
      { id: 'e5', name: 'Priya Nair', role: 'Server', department: 'Service', shift: 'Evening', base_salary: 16000 },
      { id: 'e6', name: 'Rahul Verma', role: 'Operations Lead', department: 'Operations', shift: 'Night', base_salary: 14000 }
    ];

    const insertEmp = db.prepare(
      'INSERT INTO employees (id, name, role, department, shift, base_salary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const emp of initialEmployees) {
      insertEmp.run(emp.id, emp.name, emp.role, emp.department, emp.shift, emp.base_salary, now);
    }

    // Seed past 14 days of attendance (up to yesterday)
    const today = getLocalDateStr();
    const insertAtt = db.prepare(`
      INSERT INTO attendance_records
      (employee_id, date, status, check_in, check_out, working_hours, overtime_hours, is_late, is_early_leave, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (let offset = 14; offset >= 1; offset--) {
      const dateStr = addDays(today, -offset);
      initialEmployees.forEach((emp, idx) => {
        let status = 'present';
        let checkIn = SHIFT_CONFIG[emp.shift].defaultIn;
        let checkOut = SHIFT_CONFIG[emp.shift].defaultOut;
        let overtime = 0;

        // Deterministic realistic variations
        if ((offset + idx) % 11 === 0) {
          status = 'absent';
        } else if ((offset + idx) % 9 === 0) {
          status = 'absent_informed';
        } else {
          if ((offset + idx) % 5 === 0) {
            // Late entry
            checkIn = emp.shift === 'Morning' ? '09:28' : emp.shift === 'Evening' ? '14:25' : '22:22';
          }
          if ((offset + idx) % 7 === 0) {
            // Early leave
            checkOut = emp.shift === 'Morning' ? '16:30' : emp.shift === 'Evening' ? '21:30' : '05:30';
          } else if ((offset + idx) % 4 === 0) {
            // Overtime
            overtime = 1.5;
            checkOut = emp.shift === 'Morning' ? '18:30' : emp.shift === 'Evening' ? '23:30' : '07:30';
          }
        }

        const metrics = computeTimingMetrics(emp.shift, status, checkIn, checkOut, null, overtime);
        insertAtt.run(
          emp.id,
          dateStr,
          status,
          metrics.checkIn,
          metrics.checkOut,
          metrics.workingHours,
          metrics.overtimeHours,
          metrics.isLate,
          metrics.isEarlyLeave,
          now
        );
      });
    }
  }

  const revCount = db.prepare('SELECT COUNT(*) AS cnt FROM revenue_logs').get().cnt;
  if (revCount === 0) {
    const today = getLocalDateStr();
    const now = new Date().toISOString();
    const insertRev = db.prepare(
      'INSERT INTO revenue_logs (date, table_name, total, labor_cost, items_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const sampleDailyRevenues = [4200, 4850, 5100, 4600, 5900, 6400, 6800, 4500, 5200, 5400, 4950, 6100, 6750, 5800];
    for (let offset = 14; offset >= 1; offset--) {
      const dateStr = addDays(today, -offset);
      const rev = sampleDailyRevenues[14 - offset];
      const labor = Number((rev * 0.14).toFixed(2));
      insertRev.run(dateStr, 'Table 1', rev, labor, '[]', now);
    }
  }
}

initSchema();
seedIfEmpty();

// Ensure Dec 1, 2026 through yesterday have complete data for Calendar Summary
function ensureDec1ToYesterdaySeeded() {
  const today = getLocalDateStr();
  const start = '2026-12-01';
  if (today <= start) return;

  const employees = db.prepare('SELECT * FROM employees').all();
  if (employees.length === 0) return;

  const now = new Date().toISOString();
  const checkAtt = db.prepare('SELECT COUNT(*) AS cnt FROM attendance_records WHERE date = ?');
  const insertAtt = db.prepare(`
    INSERT OR IGNORE INTO attendance_records
    (employee_id, date, status, check_in, check_out, working_hours, overtime_hours, is_late, is_early_leave, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const checkRev = db.prepare('SELECT COUNT(*) AS cnt FROM revenue_logs WHERE date = ?');
  const insertRev = db.prepare(
    'INSERT INTO revenue_logs (date, table_name, total, labor_cost, items_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );

  let cursor = start;
  let dayIdx = 0;
  while (cursor < today && dayIdx < 60) {
    if (checkAtt.get(cursor).cnt === 0) {
      employees.forEach((emp, idx) => {
        let status = 'present';
        let checkIn = (SHIFT_CONFIG[emp.shift] || SHIFT_CONFIG.Morning).defaultIn;
        let checkOut = (SHIFT_CONFIG[emp.shift] || SHIFT_CONFIG.Morning).defaultOut;
        let overtime = 0;
        if ((dayIdx + idx) % 11 === 0) status = 'absent';
        else if ((dayIdx + idx) % 9 === 0) status = 'absent_informed';
        else {
          if ((dayIdx + idx) % 5 === 0) checkIn = emp.shift === 'Morning' ? '09:25' : emp.shift === 'Evening' ? '14:22' : '22:20';
          if ((dayIdx + idx) % 7 === 0) checkOut = emp.shift === 'Morning' ? '16:35' : emp.shift === 'Evening' ? '21:35' : '05:35';
          else if ((dayIdx + idx) % 4 === 0) {
            overtime = 1.5;
            checkOut = emp.shift === 'Morning' ? '18:30' : emp.shift === 'Evening' ? '23:30' : '07:30';
          }
        }
        const metrics = computeTimingMetrics(emp.shift, status, checkIn, checkOut, null, overtime);
        insertAtt.run(emp.id, cursor, status, metrics.checkIn, metrics.checkOut, metrics.workingHours, metrics.overtimeHours, metrics.isLate, metrics.isEarlyLeave, now);
      });
    }
    if (checkRev.get(cursor).cnt === 0) {
      const baseRev = 4300 + ((dayIdx * 470) % 2600);
      insertRev.run(cursor, `Table ${(dayIdx % 6) + 1}`, baseRev, Number((baseRev * 0.14).toFixed(2)), '[]', now);
    }
    cursor = addDays(cursor, 1);
    dayIdx++;
  }
}

ensureDec1ToYesterdaySeeded();

module.exports = {
  db,
  getLocalDateStr,
  addDays,
  SHIFT_CONFIG,
  computeTimingMetrics
};

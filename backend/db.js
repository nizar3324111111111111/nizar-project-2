const mysql = require('mysql2/promise');

const DB_CONFIG = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'smartstock_erp',
  allowPublicKeyRetrieval: true
};

let pool = null;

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
    if (durationMins < 0) durationMins += 24 * 60;
    workingHours = Number((durationMins / 60).toFixed(2));

    let inDiff = inMins - cfg.startMin;
    if (shift === 'Night' && inMins < 12 * 60) inDiff += 24 * 60;
    if (inDiff > 10) isLate = 1;

    let outDiff = cfg.endMin - outMins;
    if (shift === 'Night' && outMins > 12 * 60) outDiff += 24 * 60;
    if (outDiff > 10) isEarlyLeave = 1;
  }

  let overtimeHours = Number(manualOvertimeHours || 0);
  if (Number.isNaN(overtimeHours) || overtimeHours < 0) overtimeHours = 0;
  if (overtimeHours === 0 && workingHours > 8) {
    overtimeHours = Number((workingHours - 8).toFixed(2));
  }

  return { checkIn: finalIn, checkOut: finalOut, workingHours, overtimeHours, isLate, isEarlyLeave };
}

async function initDatabase() {
  const adminConn = await mysql.createConnection({
    host: DB_CONFIG.host,
    port: DB_CONFIG.port,
    user: DB_CONFIG.user,
    password: DB_CONFIG.password,
    allowPublicKeyRetrieval: true
  });

  await adminConn.query(`CREATE DATABASE IF NOT EXISTS \`${DB_CONFIG.database}\``);
  await adminConn.end();

  pool = mysql.createPool({
    ...DB_CONFIG,
    waitForConnections: true,
    connectionLimit: 10,
    dateStrings: true
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS employees (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      role VARCHAR(100) NOT NULL,
      department VARCHAR(80) NOT NULL DEFAULT 'Kitchen',
      shift VARCHAR(40) NOT NULL DEFAULT 'Morning',
      base_salary DECIMAL(10, 2) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS attendance_records (
      id INT AUTO_INCREMENT PRIMARY KEY,
      employee_id VARCHAR(64) NOT NULL,
      date DATE NOT NULL,
      status ENUM('present', 'absent', 'absent_informed') NOT NULL,
      check_in VARCHAR(10) NULL,
      check_out VARCHAR(10) NULL,
      working_hours DECIMAL(5, 2) NOT NULL DEFAULT 0,
      overtime_hours DECIMAL(5, 2) NOT NULL DEFAULT 0,
      is_late TINYINT(1) NOT NULL DEFAULT 0,
      is_early_leave TINYINT(1) NOT NULL DEFAULT 0,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_emp_date (employee_id, date),
      INDEX idx_att_date (date),
      CONSTRAINT fk_att_emp FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS revenue_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      date DATE NOT NULL,
      table_name VARCHAR(64) NULL,
      total DECIMAL(10, 2) NOT NULL,
      labor_cost DECIMAL(10, 2) NOT NULL DEFAULT 0,
      items_json JSON NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_rev_date (date)
    )
  `);

  await seedIfEmpty();
  return pool;
}

async function seedIfEmpty() {
  const [empRows] = await pool.query('SELECT COUNT(*) AS cnt FROM employees');
  if (empRows[0].cnt === 0) {
    const initialEmployees = [
      ['e1', 'John Doe', 'Chef', 'Kitchen', 'Morning', 30000],
      ['e2', 'Jane Smith', 'Waiter', 'Service', 'Morning', 15000],
      ['e3', 'Alice Cook', 'Sous Chef', 'Kitchen', 'Evening', 22000],
      ['e4', 'Bob Martin', 'Cashier', 'Front Desk', 'Morning', 18000],
      ['e5', 'Priya Nair', 'Server', 'Service', 'Evening', 16000],
      ['e6', 'Rahul Verma', 'Operations Lead', 'Operations', 'Night', 14000]
    ];
    for (const emp of initialEmployees) {
      await pool.query(
        'INSERT INTO employees (id, name, role, department, shift, base_salary) VALUES (?, ?, ?, ?, ?, ?)',
        emp
      );
    }
  }

  const [employees] = await pool.query('SELECT * FROM employees');
  const today = getLocalDateStr();
  const start = '2026-12-01';
  if (today <= start || employees.length === 0) return;

  const sampleMenus = [
    { id: 'm1', name: 'Classic Burger', price: 999 },
    { id: 'm2', name: 'Double Cheese Burger', price: 1299 },
    { id: 'm3', name: 'French Fries', price: 399 },
    { id: 'm4', name: 'Margherita Pizza', price: 1199 }
  ];

  let cursor = start;
  let dayIdx = 0;
  while (cursor < today && dayIdx < 60) {
    const [attCnt] = await pool.query('SELECT COUNT(*) AS cnt FROM attendance_records WHERE date = ?', [cursor]);
    if (attCnt[0].cnt === 0) {
      for (let idx = 0; idx < employees.length; idx++) {
        const emp = employees[idx];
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
        await pool.query(
          `INSERT IGNORE INTO attendance_records
           (employee_id, date, status, check_in, check_out, working_hours, overtime_hours, is_late, is_early_leave)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [emp.id, cursor, status, metrics.checkIn, metrics.checkOut, metrics.workingHours, metrics.overtimeHours, metrics.isLate, metrics.isEarlyLeave]
        );
      }
    }

    const [revCnt] = await pool.query('SELECT COUNT(*) AS cnt FROM revenue_logs WHERE date = ?', [cursor]);
    if (revCnt[0].cnt === 0) {
      const ordersToday = 3 + (dayIdx % 4);
      for (let o = 0; o < ordersToday; o++) {
        const primaryItem = sampleMenus[(dayIdx + o) % sampleMenus.length];
        const secondaryItem = sampleMenus[(dayIdx + 1) % sampleMenus.length];
        const qty1 = 1 + ((dayIdx + o) % 3);
        const qty2 = 1;
        const items = [
          { id: primaryItem.id, name: primaryItem.name, qty: qty1, price: primaryItem.price },
          { id: secondaryItem.id, name: secondaryItem.name, qty: qty2, price: secondaryItem.price }
        ];
        const total = Number(((primaryItem.price * qty1 + secondaryItem.price * qty2) * 1.08).toFixed(2));
        const labor = Number((total * 0.14).toFixed(2));
        await pool.query(
          'INSERT INTO revenue_logs (date, table_name, total, labor_cost, items_json) VALUES (?, ?, ?, ?, ?)',
          [cursor, `Table ${((dayIdx + o) % 10) + 1}`, total, labor, JSON.stringify(items)]
        );
      }
    }

    cursor = addDays(cursor, 1);
    dayIdx++;
  }
}

function getPool() {
  if (!pool) throw new Error('Database not initialized');
  return pool;
}

module.exports = {
  initDatabase,
  getPool,
  getLocalDateStr,
  addDays,
  SHIFT_CONFIG,
  computeTimingMetrics
};

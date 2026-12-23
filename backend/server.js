require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
const express = require('express');
const cors = require('cors');
const path = require('node:path');
const { initDatabase, getPool, getLocalDateStr, addDays, computeTimingMetrics } = require('./db');
const { buildAttendanceSummaryPdf } = require('./pdfGenerator');

const PORT = process.env.PORT || 8080;
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Serve React frontend without stale caching
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});
app.use(express.static(FRONTEND_DIR));

function isValidDate(str) {
  return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str);
}

function isValidMonth(str) {
  return typeof str === 'string' && /^\d{4}-\d{2}$/.test(str);
}

async function getAbsentInformedCountForYear(employeeId, year, excludeDate = null) {
  const pool = getPool();
  if (excludeDate) {
    const [rows] = await pool.query(
      `SELECT COUNT(*) AS cnt FROM attendance_records
       WHERE employee_id = ? AND status = 'absent_informed' AND YEAR(date) = ? AND date != ?`,
      [employeeId, Number(year), excludeDate]
    );
    return rows[0]?.cnt || 0;
  }
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS cnt FROM attendance_records
     WHERE employee_id = ? AND status = 'absent_informed' AND YEAR(date) = ?`,
    [employeeId, Number(year)]
  );
  return rows[0]?.cnt || 0;
}

function resolveSummaryPeriod(query) {
  const today = getLocalDateStr();
  const currentYear = today.slice(0, 4);
  const currentMonth = today.slice(0, 7);

  let { startDate, endDate, month, year } = query;

  if (isValidDate(startDate) && isValidDate(endDate)) {
    if (startDate > endDate) [startDate, endDate] = [endDate, startDate];
    return { startDate, endDate, label: `${startDate} to ${endDate}`, yearRef: endDate.slice(0, 4) };
  }

  if (isValidMonth(month)) {
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return {
      startDate: `${month}-01`,
      endDate: `${month}-${String(lastDay).padStart(2, '0')}`,
      label: `Month ${month}`,
      yearRef: String(y)
    };
  }

  if (year && /^\d{4}$/.test(year)) {
    return {
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      label: `Year ${year}`,
      yearRef: year
    };
  }

  const [y, m] = currentMonth.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    startDate: `${currentMonth}-01`,
    endDate: `${currentMonth}-${String(lastDay).padStart(2, '0')}`,
    label: `Month ${currentMonth}`,
    yearRef: currentYear
  };
}

async function computeOverallSummary(query) {
  const pool = getPool();
  const period = resolveSummaryPeriod(query);
  const [employees] = await pool.query('SELECT * FROM employees ORDER BY name ASC');
  const [records] = await pool.query(
    'SELECT * FROM attendance_records WHERE date >= ? AND date <= ?',
    [period.startDate, period.endDate]
  );

  const recordsByEmp = {};
  for (const r of records) {
    if (!recordsByEmp[r.employee_id]) recordsByEmp[r.employee_id] = [];
    recordsByEmp[r.employee_id].push(r);
  }

  let totalPresentDays = 0;
  let totalAbsentDays = 0;
  let totalAbsentInformedDays = 0;
  let totalSalaryDeductions = 0;

  const employeeSummary = [];
  for (const emp of employees) {
    const empRecs = recordsByEmp[emp.id] || [];
    let presentDays = 0;
    let absentDays = 0;
    let absentInformedDays = 0;
    let totalWorkingHours = 0;
    let overtimeHours = 0;

    for (const r of empRecs) {
      if (r.status === 'present') presentDays++;
      else if (r.status === 'absent') absentDays++;
      else if (r.status === 'absent_informed') absentInformedDays++;
      totalWorkingHours += Number(r.working_hours || 0);
      overtimeHours += Number(r.overtime_hours || 0);
    }

    totalPresentDays += presentDays;
    totalAbsentDays += absentDays;
    totalAbsentInformedDays += absentInformedDays;

    const baseSalary = Number(emp.base_salary);
    const dailyWage = baseSalary / 30;
    const overtimeRate = (dailyWage / 8) * 1.5;

    const salaryDeduction = Number((absentDays * dailyWage).toFixed(2));
    const overtimeBonus = Number((overtimeHours * overtimeRate).toFixed(2));
    const netPay = Number((baseSalary - salaryDeduction + overtimeBonus).toFixed(2));
    totalSalaryDeductions += salaryDeduction;

    const absentInformedUsedYear = await getAbsentInformedCountForYear(emp.id, period.yearRef);
    employeeSummary.push({
      id: emp.id,
      name: emp.name,
      role: emp.role,
      department: emp.department,
      shift: emp.shift,
      baseSalary,
      presentDays,
      absentDays,
      absentInformedDays,
      absentInformedUsedYear,
      absentInformedRemainingYear: Math.max(0, 10 - absentInformedUsedYear),
      totalWorkingHours: Number(totalWorkingHours.toFixed(2)),
      overtimeHours: Number(overtimeHours.toFixed(2)),
      salaryDeduction,
      overtimeBonus,
      netPay
    });
  }

  const totalMarkedDays = totalPresentDays + totalAbsentDays + totalAbsentInformedDays;
  const attendancePercentage = totalMarkedDays > 0
    ? Number(((totalPresentDays / totalMarkedDays) * 100).toFixed(1))
    : 0;

  return {
    period,
    totalEmployees: employees.length,
    totalPresentDays,
    totalAbsentDays,
    totalAbsentInformedDays,
    attendancePercentage,
    totalSalaryDeductions: Number(totalSalaryDeductions.toFixed(2)),
    employeeSummary
  };
}

async function computeDateSummary(dateStr) {
  const pool = getPool();
  const [employees] = await pool.query('SELECT * FROM employees ORDER BY name ASC');
  const [records] = await pool.query('SELECT * FROM attendance_records WHERE date = ?', [dateStr]);
  const recordMap = new Map(records.map(r => [r.employee_id, r]));
  const year = dateStr.slice(0, 4);

  let presentCount = 0;
  let absentCount = 0;
  let absentInformedCount = 0;
  let lateEntries = 0;
  let earlyLeavers = 0;
  let totalWorkingHours = 0;
  let overtimeHours = 0;

  const employeeDetails = [];
  for (const emp of employees) {
    const rec = recordMap.get(emp.id);
    const used = await getAbsentInformedCountForYear(emp.id, year);

    if (rec) {
      if (rec.status === 'present') presentCount++;
      else if (rec.status === 'absent') absentCount++;
      else if (rec.status === 'absent_informed') absentInformedCount++;

      if (rec.is_late) lateEntries++;
      if (rec.is_early_leave) earlyLeavers++;
      totalWorkingHours += Number(rec.working_hours || 0);
      overtimeHours += Number(rec.overtime_hours || 0);
    }

    employeeDetails.push({
      employeeId: emp.id,
      name: emp.name,
      role: emp.role,
      department: emp.department,
      shift: emp.shift,
      baseSalary: Number(emp.base_salary),
      status: rec ? rec.status : 'unmarked',
      checkIn: rec ? rec.check_in : null,
      checkOut: rec ? rec.check_out : null,
      workingHours: rec ? Number(rec.working_hours || 0) : 0,
      overtimeHours: rec ? Number(rec.overtime_hours || 0) : 0,
      isLate: rec ? Boolean(rec.is_late) : false,
      isEarlyLeave: rec ? Boolean(rec.is_early_leave) : false,
      absentInformedUsed: used,
      absentInformedRemaining: Math.max(0, 10 - used)
    });
  }

  return {
    date: dateStr,
    totalEmployees: employees.length,
    presentCount,
    absentCount,
    absentInformedCount,
    lateEntries,
    earlyLeavers,
    totalWorkingHours: Number(totalWorkingHours.toFixed(2)),
    overtimeHours: Number(overtimeHours.toFixed(2)),
    employeeDetails
  };
}

async function computeSalesStatsForDate(dateStr) {
  const pool = getPool();
  const [rows] = await pool.query(
    'SELECT total, labor_cost, items_json FROM revenue_logs WHERE date = ?',
    [dateStr]
  );

  let todayRevenue = 0;
  let todayLaborCost = 0;
  const itemCounts = {};

  for (const r of rows) {
    todayRevenue += Number(r.total || 0);
    todayLaborCost += Number(r.labor_cost || 0);
    let items = [];
    if (typeof r.items_json === 'string') {
      try { items = JSON.parse(r.items_json); } catch { items = []; }
    } else if (Array.isArray(r.items_json)) {
      items = r.items_json;
    }
    for (const item of items) {
      const name = item.name || item.id || 'Item';
      itemCounts[name] = (itemCounts[name] || 0) + Number(item.qty || 1);
    }
  }

  let mostSoldItem = { name: 'No sales yet', qty: 0 };
  for (const [name, qty] of Object.entries(itemCounts)) {
    if (qty > mostSoldItem.qty) {
      mostSoldItem = { name, qty };
    }
  }

  return {
    numberOfSales: rows.length,
    mostSoldItem,
    todayRevenue: Number(todayRevenue.toFixed(2)),
    todayLaborCost: Number(todayLaborCost.toFixed(2)),
    grossProfit: Number((todayRevenue - todayLaborCost).toFixed(2))
  };
}

async function computeDailyAnalysis(dateStr) {
  const pool = getPool();
  const dateSummary = await computeDateSummary(dateStr);
  const total = dateSummary.totalEmployees;
  const pct = (n) => (total > 0 ? Number(((n / total) * 100).toFixed(1)) : 0);

  const presentDetails = dateSummary.employeeDetails.filter(e => e.status === 'present');
  const lateComers = presentDetails.filter(e => e.isLate).map(e => ({
    id: e.employeeId, name: e.name, department: e.department, shift: e.shift, checkIn: e.checkIn
  }));
  const earlyLeavers = presentDetails.filter(e => e.isEarlyLeave).map(e => ({
    id: e.employeeId, name: e.name, department: e.department, shift: e.shift, checkOut: e.checkOut
  }));

  const workingHoursList = presentDetails.map(e => ({ name: e.name, hours: e.workingHours }));
  const avgWorkingHours = workingHoursList.length > 0
    ? Number((workingHoursList.reduce((s, x) => s + x.hours, 0) / workingHoursList.length).toFixed(2))
    : 0;

  let highestWorkingHours = { hours: 0, employeeName: '-' };
  let lowestWorkingHours = { hours: 0, employeeName: '-' };
  if (workingHoursList.length > 0) {
    const sorted = [...workingHoursList].sort((a, b) => b.hours - a.hours);
    highestWorkingHours = { hours: sorted[0].hours, employeeName: sorted[0].name };
    lowestWorkingHours = { hours: sorted[sorted.length - 1].hours, employeeName: sorted[sorted.length - 1].name };
  }

  const groupBy = (key) => {
    const map = {};
    for (const emp of dateSummary.employeeDetails) {
      const k = emp[key] || 'General';
      if (!map[k]) map[k] = { name: k, total: 0, present: 0, absent: 0, absentInformed: 0 };
      map[k].total++;
      if (emp.status === 'present') map[k].present++;
      else if (emp.status === 'absent') map[k].absent++;
      else if (emp.status === 'absent_informed') map[k].absentInformed++;
    }
    return Object.values(map).map(g => ({
      ...g,
      attendancePct: g.total > 0 ? Number(((g.present / g.total) * 100).toFixed(1)) : 0
    }));
  };

  const getDayPresentPct = async (d) => {
    const [recs] = await pool.query('SELECT status FROM attendance_records WHERE date = ?', [d]);
    const pres = recs.filter(r => r.status === 'present').length;
    return total > 0 ? Number(((pres / total) * 100).toFixed(1)) : 0;
  };

  const todayPresentPct = pct(dateSummary.presentCount);
  const yesterdayPresentPct = await getDayPresentPct(addDays(dateStr, -1));
  const lastWeekPresentPct = await getDayPresentPct(addDays(dateStr, -7));

  const last7Days = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(dateStr, -i);
    const [revRows] = await pool.query('SELECT COALESCE(SUM(total), 0) AS rev FROM revenue_logs WHERE date = ?', [d]);
    last7Days.push({
      date: d,
      label: d.slice(5),
      presentPct: await getDayPresentPct(d),
      revenue: Number(Number(revRows[0]?.rev || 0).toFixed(2))
    });
  }

  const salesStats = await computeSalesStatsForDate(dateStr);
  const past14Start = addDays(dateStr, -14);
  const [pastRows] = await pool.query(
    'SELECT date, COALESCE(SUM(total), 0) AS rev FROM revenue_logs WHERE date >= ? AND date < ? GROUP BY date ORDER BY date ASC',
    [past14Start, dateStr]
  );

  const pastAvgDaily = pastRows.length > 0
    ? pastRows.reduce((s, r) => s + Number(r.rev), 0) / pastRows.length
    : 5000;

  let momentum = 1.0;
  if (pastRows.length >= 6) {
    const recent3 = pastRows.slice(-3).reduce((s, r) => s + Number(r.rev), 0) / 3;
    const earlier = pastRows.slice(0, -3).reduce((s, r) => s + Number(r.rev), 0) / (pastRows.length - 3);
    if (earlier > 0) momentum = Math.min(1.25, Math.max(0.85, recent3 / earlier));
  }

  const attendanceFactor = total > 0 ? Math.max(0.75, 0.8 + (todayPresentPct / 100) * 0.25) : 1.0;
  const productivityFactor = avgWorkingHours > 0 ? Math.min(1.2, Math.max(0.85, avgWorkingHours / 8)) : 1.0;

  const effectiveDailyRunRate = salesStats.todayRevenue > 0
    ? (salesStats.todayRevenue * 0.35 + pastAvgDaily * 0.65) * momentum * attendanceFactor * productivityFactor
    : pastAvgDaily * momentum * attendanceFactor * productivityFactor;

  return {
    date: dateStr,
    totalEmployees: total,
    presentCount: dateSummary.presentCount,
    presentPct: todayPresentPct,
    absentCount: dateSummary.absentCount,
    absentPct: pct(dateSummary.absentCount),
    absentInformedCount: dateSummary.absentInformedCount,
    absentInformedPct: pct(dateSummary.absentInformedCount),
    lateComers: { count: lateComers.length, list: lateComers },
    earlyLeavers: { count: earlyLeavers.length, list: earlyLeavers },
    avgWorkingHours,
    highestWorkingHours,
    lowestWorkingHours,
    totalOvertimeHours: dateSummary.overtimeHours,
    departmentWise: groupBy('department'),
    shiftWise: groupBy('shift'),
    salesStats: {
      numberOfSales: salesStats.numberOfSales,
      mostSoldItem: salesStats.mostSoldItem
    },
    trends: {
      yesterdayPresentPct,
      yesterdayDiffPct: Number((todayPresentPct - yesterdayPresentPct).toFixed(1)),
      lastWeekPresentPct,
      lastWeekDiffPct: Number((todayPresentPct - lastWeekPresentPct).toFixed(1)),
      last7Days
    },
    revenueOverview: {
      todayRevenue: salesStats.todayRevenue,
      todayLaborCost: salesStats.todayLaborCost,
      grossProfit: salesStats.grossProfit,
      weeklyRevenue: Number((effectiveDailyRunRate * 7).toFixed(2)),
      monthlyRevenue: Number((effectiveDailyRunRate * 30).toFixed(2)),
      yearlyRevenue: Number((effectiveDailyRunRate * 365).toFixed(2))
    }
  };
}

// REST API Endpoints
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', database: 'mysql', today: getLocalDateStr() });
});

app.get('/api/employees', async (req, res, next) => {
  try {
    const year = req.query.year || getLocalDateStr().slice(0, 4);
    const [employees] = await getPool().query('SELECT * FROM employees ORDER BY name ASC');
    const result = [];
    for (const emp of employees) {
      const used = await getAbsentInformedCountForYear(emp.id, year);
      result.push({
        id: emp.id,
        name: emp.name,
        role: emp.role,
        department: emp.department,
        shift: emp.shift,
        baseSalary: Number(emp.base_salary),
        absentInformedUsed: used,
        absentInformedRemaining: Math.max(0, 10 - used)
      });
    }
    res.json({ year, employees: result });
  } catch (err) {
    next(err);
  }
});

app.post('/api/employees', async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    const role = String(req.body.role || '').trim();
    const department = String(req.body.department || 'Kitchen').trim() || 'Kitchen';
    const shift = ['Morning', 'Evening', 'Night'].includes(req.body.shift) ? req.body.shift : 'Morning';
    const baseSalary = Number(req.body.baseSalary);

    if (!name || !role || Number.isNaN(baseSalary) || baseSalary <= 0) {
      return res.status(400).json({ error: 'Valid name, role, and positive baseSalary are required.' });
    }

    const id = 'e' + Date.now();
    await getPool().query(
      'INSERT INTO employees (id, name, role, department, shift, base_salary) VALUES (?, ?, ?, ?, ?, ?)',
      [id, name, role, department, shift, baseSalary]
    );
    res.status(201).json({
      id, name, role, department, shift, baseSalary,
      absentInformedUsed: 0, absentInformedRemaining: 10
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/attendance/calendar', async (req, res, next) => {
  try {
    const today = getLocalDateStr();
    const month = isValidMonth(req.query.month) ? req.query.month : today.slice(0, 7);
    const pool = getPool();

    const [empCntRows] = await pool.query('SELECT COUNT(*) AS cnt FROM employees');
    const totalEmployees = empCntRows[0].cnt;

    const [rows] = await pool.query(
      `SELECT DATE_FORMAT(date, '%Y-%m-%d') AS dateStr,
        SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS presentCount,
        SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absentCount,
        SUM(CASE WHEN status = 'absent_informed' THEN 1 ELSE 0 END) AS absentInformedCount,
        COUNT(*) AS markedCount
      FROM attendance_records
      WHERE DATE_FORMAT(date, '%Y-%m') = ?
      GROUP BY date`,
      [month]
    );

    const days = {};
    for (const r of rows) {
      days[r.dateStr] = {
        presentCount: Number(r.presentCount),
        absentCount: Number(r.absentCount),
        absentInformedCount: Number(r.absentInformedCount),
        markedCount: Number(r.markedCount),
        totalEmployees
      };
    }
    res.json({ month, today, totalEmployees, days });
  } catch (err) {
    next(err);
  }
});

app.get('/api/attendance/date', async (req, res, next) => {
  try {
    const dateStr = isValidDate(req.query.date) ? req.query.date : getLocalDateStr();
    res.json(await computeDateSummary(dateStr));
  } catch (err) {
    next(err);
  }
});

app.post('/api/attendance/mark', async (req, res, next) => {
  try {
    const { employeeId, date, status, checkIn, checkOut, workingHours, overtimeHours } = req.body;
    if (!employeeId || !isValidDate(date)) {
      return res.status(400).json({ error: 'Valid employeeId and date (YYYY-MM-DD) are required.' });
    }
    if (!['present', 'absent', 'absent_informed'].includes(status)) {
      return res.status(400).json({ error: 'Status must be present, absent, or absent_informed.' });
    }

    const pool = getPool();
    const [emps] = await pool.query('SELECT * FROM employees WHERE id = ?', [employeeId]);
    if (emps.length === 0) {
      return res.status(404).json({ error: 'Employee not found.' });
    }
    const emp = emps[0];

    if (status === 'absent_informed') {
      const usedOtherDates = await getAbsentInformedCountForYear(employeeId, date.slice(0, 4), date);
      if (usedOtherDates >= 10) {
        return res.status(400).json({
          error: 'Absent & Informed limit completed for this year (10/10)',
          code: 'LIMIT_REACHED'
        });
      }
    }

    const metrics = computeTimingMetrics(
      emp.shift,
      status,
      checkIn,
      checkOut,
      workingHours !== undefined ? Number(workingHours) : null,
      overtimeHours !== undefined ? Number(overtimeHours) : 0
    );

    await pool.query(
      `INSERT INTO attendance_records
        (employee_id, date, status, check_in, check_out, working_hours, overtime_hours, is_late, is_early_leave)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
        status = VALUES(status),
        check_in = VALUES(check_in),
        check_out = VALUES(check_out),
        working_hours = VALUES(working_hours),
        overtime_hours = VALUES(overtime_hours),
        is_late = VALUES(is_late),
        is_early_leave = VALUES(is_early_leave)`,
      [
        employeeId, date, status,
        metrics.checkIn, metrics.checkOut,
        metrics.workingHours, metrics.overtimeHours,
        metrics.isLate, metrics.isEarlyLeave
      ]
    );

    res.json({
      message: 'Attendance updated successfully',
      dateSummary: await computeDateSummary(date)
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/attendance/summary', async (req, res, next) => {
  try {
    res.json(await computeOverallSummary(req.query));
  } catch (err) {
    next(err);
  }
});

app.get('/api/attendance/summary/pdf', async (req, res, next) => {
  try {
    const summary = await computeOverallSummary(req.query);
    const pdfBuffer = buildAttendanceSummaryPdf(summary, summary.period.label);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="attendance-summary-${summary.period.startDate}-to-${summary.period.endDate}.pdf"`
    );
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

app.get('/api/daily-analysis', async (req, res, next) => {
  try {
    const dateStr = isValidDate(req.query.date) ? req.query.date : getLocalDateStr();
    res.json(await computeDailyAnalysis(dateStr));
  } catch (err) {
    next(err);
  }
});

app.get('/api/forecast', async (req, res, next) => {
  try {
    const today = getLocalDateStr();
    const targetParam = req.query.targetDate;
    const targetDate = isValidDate(targetParam) && targetParam >= today ? targetParam : addDays(today, 1);
    const days = Math.min(30, Math.max(7, Number(req.query.days) || 14));

    const todayAnalysis = await computeDailyAnalysis(today);
    const [pastRows] = await getPool().query(
      'SELECT date, COALESCE(SUM(total), 0) AS rev FROM revenue_logs WHERE date <= ? GROUP BY date ORDER BY date ASC',
      [today]
    );

    const nonZeroPast = pastRows.filter(r => r.date < today);
    const historicalAvg = nonZeroPast.length > 0
      ? nonZeroPast.reduce((s, r) => s + Number(r.rev), 0) / nonZeroPast.length
      : 5000;

    const todayRev = todayAnalysis.revenueOverview.todayRevenue;
    let momentum = 1.0;
    if (nonZeroPast.length >= 6) {
      const recent3 = nonZeroPast.slice(-3).reduce((s, r) => s + Number(r.rev), 0) / 3;
      const earlier = nonZeroPast.slice(0, -3).reduce((s, r) => s + Number(r.rev), 0) / (nonZeroPast.length - 3);
      if (earlier > 0) momentum = Math.min(1.25, Math.max(0.85, recent3 / earlier));
    }

    const attendanceFactor = todayAnalysis.totalEmployees > 0
      ? Math.max(0.8, 0.85 + (todayAnalysis.presentPct / 100) * 0.2)
      : 1.0;
    const productivityFactor = todayAnalysis.avgWorkingHours > 0
      ? Math.min(1.2, Math.max(0.85, todayAnalysis.avgWorkingHours / 8))
      : 1.0;

    const baseRunRate = (todayRev > 0 ? (todayRev * 0.35 + historicalAvg * 0.65) : historicalAvg)
      * momentum * attendanceFactor * productivityFactor;

    const weekdayWeights = [1.15, 0.92, 0.94, 0.96, 1.0, 1.12, 1.22];
    const predictForDate = (dStr) => {
      const [y, m, d] = dStr.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      const weight = weekdayWeights[dt.getDay()];
      const predictedSales = Number((baseRunRate * weight).toFixed(2));
      const expectedLabor = Number((predictedSales * 0.14).toFixed(2));
      return {
        date: dStr,
        dayName: dt.toLocaleString('en-US', { weekday: 'short' }),
        predictedSales,
        lowEstimate: Number((predictedSales * 0.9).toFixed(2)),
        highEstimate: Number((predictedSales * 1.12).toFixed(2)),
        expectedLabor,
        expectedProfit: Number((predictedSales - expectedLabor).toFixed(2)),
        expectedOrders: Math.max(1, Math.round(predictedSales / 950))
      };
    };

    const upcoming = [];
    for (let i = 1; i <= days; i++) {
      upcoming.push(predictForDate(addDays(today, i)));
    }

    res.json({
      today,
      targetDate,
      selectedForecast: predictForDate(targetDate),
      weeklyProjectedSales: Number(upcoming.slice(0, 7).reduce((s, d) => s + d.predictedSales, 0).toFixed(2)),
      monthlyProjectedSales: Number((baseRunRate * 30).toFixed(2)),
      yearlyProjectedSales: Number((baseRunRate * 365).toFixed(2)),
      drivers: {
        todayLiveRevenue: todayRev,
        historicalDailyAvg: Number(historicalAvg.toFixed(2)),
        attendancePct: todayAnalysis.presentPct,
        avgWorkingHours: todayAnalysis.avgWorkingHours,
        momentumFactor: Number(momentum.toFixed(2))
      },
      upcoming
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/revenue', async (req, res, next) => {
  try {
    const total = Number(req.body.total);
    const laborCost = Number(req.body.laborCost || 0);
    const dateStr = isValidDate(req.body.date) ? req.body.date : getLocalDateStr();
    const tableName = String(req.body.table || 'Walk-in');
    const itemsJson = JSON.stringify(req.body.items || []);

    if (Number.isNaN(total) || total < 0) {
      return res.status(400).json({ error: 'Valid positive total is required.' });
    }

    await getPool().query(
      'INSERT INTO revenue_logs (date, table_name, total, labor_cost, items_json) VALUES (?, ?, ?, ?, ?)',
      [dateStr, tableName, total, laborCost, itemsJson]
    );
    res.status(201).json({ message: 'Revenue recorded', date: dateStr, total });
  } catch (err) {
    next(err);
  }
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Express error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

initDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`SmartStock Express + MySQL Server running at http://localhost:${PORT}`);
    });
  })
  .catch(err => {
    console.error('Failed to connect to MySQL:', err.message);
    process.exit(1);
  });

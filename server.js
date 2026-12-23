const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { db, getLocalDateStr, addDays, computeTimingMetrics } = require('./db');
const { buildAttendanceSummaryPdf, buildDailySummaryPdf } = require('./pdfGenerator');

const PORT = process.env.PORT || 8080;
const STATIC_DIR = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1e6) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function isValidDate(str) {
  return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str);
}

function isValidMonth(str) {
  return typeof str === 'string' && /^\d{4}-\d{2}$/.test(str);
}

function getAbsentInformedCountForYear(employeeId, year, excludeDate = null) {
  if (excludeDate) {
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt FROM attendance_records
      WHERE employee_id = ? AND status = 'absent_informed' AND date LIKE ? AND date != ?
    `).get(employeeId, `${year}-%`, excludeDate);
    return row ? row.cnt : 0;
  }
  const row = db.prepare(`
    SELECT COUNT(*) AS cnt FROM attendance_records
    WHERE employee_id = ? AND status = 'absent_informed' AND date LIKE ?
  `).get(employeeId, `${year}-%`);
  return row ? row.cnt : 0;
}

function resolveSummaryPeriod(query) {
  const today = getLocalDateStr();
  const currentYear = today.slice(0, 4);
  const currentMonth = today.slice(0, 7);

  let startDate = query.get('startDate');
  let endDate = query.get('endDate');
  const month = query.get('month');
  const year = query.get('year');

  if (isValidDate(startDate) && isValidDate(endDate)) {
    if (startDate > endDate) {
      [startDate, endDate] = [endDate, startDate];
    }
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

function computeOverallSummary(query) {
  const period = resolveSummaryPeriod(query);
  const employees = db.prepare('SELECT * FROM employees ORDER BY name ASC').all();
  const records = db.prepare(
    'SELECT * FROM attendance_records WHERE date >= ? AND date <= ?'
  ).all(period.startDate, period.endDate);

  const recordsByEmp = {};
  for (const r of records) {
    if (!recordsByEmp[r.employee_id]) recordsByEmp[r.employee_id] = [];
    recordsByEmp[r.employee_id].push(r);
  }

  let totalPresentDays = 0;
  let totalAbsentDays = 0;
  let totalAbsentInformedDays = 0;
  let totalSalaryDeductions = 0;

  const employeeSummary = employees.map(emp => {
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

    const dailyWage = emp.base_salary / 30;
    const hourlyRate = dailyWage / 8;
    const overtimeRate = hourlyRate * 1.5;

    // Absent deducts dailyWage; Absent & Informed does NOT deduct salary
    const salaryDeduction = Number((absentDays * dailyWage).toFixed(2));
    const overtimeBonus = Number((overtimeHours * overtimeRate).toFixed(2));
    const netPay = Number((emp.base_salary - salaryDeduction + overtimeBonus).toFixed(2));

    totalSalaryDeductions += salaryDeduction;

    const absentInformedUsedYear = getAbsentInformedCountForYear(emp.id, period.yearRef);
    const absentInformedRemainingYear = Math.max(0, 10 - absentInformedUsedYear);

    return {
      id: emp.id,
      name: emp.name,
      role: emp.role,
      department: emp.department,
      shift: emp.shift,
      baseSalary: emp.base_salary,
      presentDays,
      absentDays,
      absentInformedDays,
      absentInformedUsedYear,
      absentInformedRemainingYear,
      totalWorkingHours: Number(totalWorkingHours.toFixed(2)),
      overtimeHours: Number(overtimeHours.toFixed(2)),
      salaryDeduction,
      overtimeBonus,
      netPay
    };
  });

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

function computeDateSummary(dateStr) {
  const employees = db.prepare('SELECT * FROM employees ORDER BY name ASC').all();
  const records = db.prepare('SELECT * FROM attendance_records WHERE date = ?').all(dateStr);
  const recordMap = new Map(records.map(r => [r.employee_id, r]));
  const year = dateStr.slice(0, 4);

  let presentCount = 0;
  let absentCount = 0;
  let absentInformedCount = 0;
  let lateEntries = 0;
  let earlyLeavers = 0;
  let totalWorkingHours = 0;
  let overtimeHours = 0;

  const employeeDetails = employees.map(emp => {
    const rec = recordMap.get(emp.id);
    const used = getAbsentInformedCountForYear(emp.id, year);
    const remaining = Math.max(0, 10 - used);

    if (rec) {
      if (rec.status === 'present') presentCount++;
      else if (rec.status === 'absent') absentCount++;
      else if (rec.status === 'absent_informed') absentInformedCount++;

      if (rec.is_late) lateEntries++;
      if (rec.is_early_leave) earlyLeavers++;
      totalWorkingHours += Number(rec.working_hours || 0);
      overtimeHours += Number(rec.overtime_hours || 0);
    }

    return {
      employeeId: emp.id,
      name: emp.name,
      role: emp.role,
      department: emp.department,
      shift: emp.shift,
      baseSalary: emp.base_salary,
      status: rec ? rec.status : 'unmarked',
      checkIn: rec ? rec.check_in : null,
      checkOut: rec ? rec.check_out : null,
      workingHours: rec ? Number(rec.working_hours || 0) : 0,
      overtimeHours: rec ? Number(rec.overtime_hours || 0) : 0,
      isLate: rec ? Boolean(rec.is_late) : false,
      isEarlyLeave: rec ? Boolean(rec.is_early_leave) : false,
      absentInformedUsed: used,
      absentInformedRemaining: remaining
    };
  });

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

function computeDailyAnalysis(dateStr) {
  const dateSummary = computeDateSummary(dateStr);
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

  // Department-wise & Shift-wise grouping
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

  // Attendance trends (yesterday, last week, last 7 days)
  const getDayPresentPct = (d) => {
    const recs = db.prepare('SELECT status FROM attendance_records WHERE date = ?').all(d);
    const pres = recs.filter(r => r.status === 'present').length;
    return total > 0 ? Number(((pres / total) * 100).toFixed(1)) : 0;
  };

  const todayPresentPct = pct(dateSummary.presentCount);
  const yesterdayPresentPct = getDayPresentPct(addDays(dateStr, -1));
  const lastWeekPresentPct = getDayPresentPct(addDays(dateStr, -7));

  const last7Days = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(dateStr, -i);
    const revRow = db.prepare('SELECT COALESCE(SUM(total), 0) AS rev FROM revenue_logs WHERE date = ?').get(d);
    last7Days.push({
      date: d,
      label: d.slice(5),
      presentPct: getDayPresentPct(d),
      revenue: Number((revRow?.rev || 0).toFixed(2))
    });
  }

  // Hidden Revenue Forecasting Logic (exposed purely as Weekly/Monthly/Yearly Revenue)
  const todayRevRow = db.prepare(
    'SELECT COALESCE(SUM(total), 0) AS rev, COALESCE(SUM(labor_cost), 0) AS labor FROM revenue_logs WHERE date = ?'
  ).get(dateStr);
  const todayRevenue = Number((todayRevRow?.rev || 0).toFixed(2));
  const todayLaborCost = Number((todayRevRow?.labor || 0).toFixed(2));

  const past14Start = addDays(dateStr, -14);
  const pastRows = db.prepare(
    'SELECT date, COALESCE(SUM(total), 0) AS rev FROM revenue_logs WHERE date >= ? AND date < ? GROUP BY date ORDER BY date ASC'
  ).all(past14Start, dateStr);

  const pastAvgDaily = pastRows.length > 0
    ? pastRows.reduce((s, r) => s + r.rev, 0) / pastRows.length
    : 5000;

  // Trend momentum: recent 3 days vs earlier days
  let momentum = 1.0;
  if (pastRows.length >= 6) {
    const recent3 = pastRows.slice(-3).reduce((s, r) => s + r.rev, 0) / 3;
    const earlier = pastRows.slice(0, -3).reduce((s, r) => s + r.rev, 0) / (pastRows.length - 3);
    if (earlier > 0) {
      momentum = Math.min(1.25, Math.max(0.85, recent3 / earlier));
    }
  }

  // Real-time attendance & productivity adjustment
  const attendanceFactor = total > 0 ? Math.max(0.75, 0.8 + (todayPresentPct / 100) * 0.25) : 1.0;
  const productivityFactor = avgWorkingHours > 0 ? Math.min(1.2, Math.max(0.85, avgWorkingHours / 8)) : 1.0;

  // Blend real-time today's revenue with historical baseline
  const effectiveDailyRunRate = todayRevenue > 0
    ? (todayRevenue * 0.35 + pastAvgDaily * 0.65) * momentum * attendanceFactor * productivityFactor
    : pastAvgDaily * momentum * attendanceFactor * productivityFactor;

  const weeklyRevenue = Number((effectiveDailyRunRate * 7).toFixed(2));
  const monthlyRevenue = Number((effectiveDailyRunRate * 30).toFixed(2));
  const yearlyRevenue = Number((effectiveDailyRunRate * 365).toFixed(2));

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
    trends: {
      yesterdayPresentPct,
      yesterdayDiffPct: Number((todayPresentPct - yesterdayPresentPct).toFixed(1)),
      lastWeekPresentPct,
      lastWeekDiffPct: Number((todayPresentPct - lastWeekPresentPct).toFixed(1)),
      last7Days
    },
    revenueOverview: {
      todayRevenue,
      todayLaborCost,
      grossProfit: Number((todayRevenue - todayLaborCost).toFixed(2)),
      weeklyRevenue,
      monthlyRevenue,
      yearlyRevenue
    }
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url, `http://localhost:${PORT}`);
    const pathname = reqUrl.pathname;

    // API Routes
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { status: 'ok', today: getLocalDateStr() });
    }

    if (pathname === '/api/employees' && req.method === 'GET') {
      const year = reqUrl.searchParams.get('year') || getLocalDateStr().slice(0, 4);
      const employees = db.prepare('SELECT * FROM employees ORDER BY name ASC').all();
      const result = employees.map(emp => {
        const used = getAbsentInformedCountForYear(emp.id, year);
        return {
          id: emp.id,
          name: emp.name,
          role: emp.role,
          department: emp.department,
          shift: emp.shift,
          baseSalary: emp.base_salary,
          absentInformedUsed: used,
          absentInformedRemaining: Math.max(0, 10 - used)
        };
      });
      return sendJson(res, 200, { year, employees: result });
    }

    if (pathname === '/api/employees' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const role = String(body.role || '').trim();
      const department = String(body.department || 'Kitchen').trim() || 'Kitchen';
      const shift = ['Morning', 'Evening', 'Night'].includes(body.shift) ? body.shift : 'Morning';
      const baseSalary = Number(body.baseSalary);

      if (!name || !role || Number.isNaN(baseSalary) || baseSalary <= 0) {
        return sendJson(res, 400, { error: 'Valid name, role, and positive baseSalary are required.' });
      }

      const id = 'e' + Date.now();
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO employees (id, name, role, department, shift, base_salary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(id, name, role, department, shift, baseSalary, now);

      return sendJson(res, 201, {
        id, name, role, department, shift, baseSalary,
        absentInformedUsed: 0, absentInformedRemaining: 10
      });
    }

    if (pathname === '/api/attendance/calendar' && req.method === 'GET') {
      const today = getLocalDateStr();
      const month = isValidMonth(reqUrl.searchParams.get('month'))
        ? reqUrl.searchParams.get('month')
        : today.slice(0, 7);

      const totalEmployees = db.prepare('SELECT COUNT(*) AS cnt FROM employees').get().cnt;
      const rows = db.prepare(`
        SELECT date,
          SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS presentCount,
          SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absentCount,
          SUM(CASE WHEN status = 'absent_informed' THEN 1 ELSE 0 END) AS absentInformedCount,
          COUNT(*) AS markedCount
        FROM attendance_records
        WHERE date LIKE ?
        GROUP BY date
      `).all(`${month}-%`);

      const days = {};
      for (const r of rows) {
        days[r.date] = {
          presentCount: r.presentCount,
          absentCount: r.absentCount,
          absentInformedCount: r.absentInformedCount,
          markedCount: r.markedCount,
          totalEmployees
        };
      }
      return sendJson(res, 200, { month, today, totalEmployees, days });
    }

    if (pathname === '/api/attendance/date' && req.method === 'GET') {
      const dateParam = reqUrl.searchParams.get('date');
      const dateStr = isValidDate(dateParam) ? dateParam : getLocalDateStr();
      return sendJson(res, 200, computeDateSummary(dateStr));
    }

    if (pathname === '/api/attendance/mark' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const { employeeId, date, status, checkIn, checkOut, workingHours, overtimeHours } = body;

      if (!employeeId || !isValidDate(date)) {
        return sendJson(res, 400, { error: 'Valid employeeId and date (YYYY-MM-DD) are required.' });
      }
      if (!['present', 'absent', 'absent_informed'].includes(status)) {
        return sendJson(res, 400, { error: 'Status must be present, absent, or absent_informed.' });
      }

      const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
      if (!emp) {
        return sendJson(res, 404, { error: 'Employee not found.' });
      }

      const year = date.slice(0, 4);
      if (status === 'absent_informed') {
        const usedOtherDates = getAbsentInformedCountForYear(employeeId, year, date);
        if (usedOtherDates >= 10) {
          return sendJson(res, 400, {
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

      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO attendance_records
          (employee_id, date, status, check_in, check_out, working_hours, overtime_hours, is_late, is_early_leave, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(employee_id, date) DO UPDATE SET
          status = excluded.status,
          check_in = excluded.check_in,
          check_out = excluded.check_out,
          working_hours = excluded.working_hours,
          overtime_hours = excluded.overtime_hours,
          is_late = excluded.is_late,
          is_early_leave = excluded.is_early_leave,
          updated_at = excluded.updated_at
      `).run(
        employeeId,
        date,
        status,
        metrics.checkIn,
        metrics.checkOut,
        metrics.workingHours,
        metrics.overtimeHours,
        metrics.isLate,
        metrics.isEarlyLeave,
        now
      );

      return sendJson(res, 200, {
        message: 'Attendance updated successfully',
        dateSummary: computeDateSummary(date)
      });
    }

    if (pathname === '/api/attendance/summary' && req.method === 'GET') {
      return sendJson(res, 200, computeOverallSummary(reqUrl.searchParams));
    }

    if (pathname === '/api/attendance/summary/pdf' && req.method === 'GET') {
      const summary = computeOverallSummary(reqUrl.searchParams);
      const pdfBuffer = buildAttendanceSummaryPdf(summary, summary.period.label);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="attendance-summary-${summary.period.startDate}-to-${summary.period.endDate}.pdf"`,
        'Content-Length': pdfBuffer.length
      });
      return res.end(pdfBuffer);
    }

    if (pathname === '/api/daily-analysis' && req.method === 'GET') {
      const dateParam = reqUrl.searchParams.get('date');
      const dateStr = isValidDate(dateParam) ? dateParam : getLocalDateStr();
      return sendJson(res, 200, computeDailyAnalysis(dateStr));
    }

    if (pathname === '/api/daily-analysis/pdf' && req.method === 'GET') {
      const dateParam = reqUrl.searchParams.get('date');
      const dateStr = isValidDate(dateParam) ? dateParam : getLocalDateStr();
      const analysis = computeDailyAnalysis(dateStr);
      const dateSummary = computeDateSummary(dateStr);
      const pdfBuffer = buildDailySummaryPdf(analysis, dateSummary);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="daily-summary-${dateStr}.pdf"`,
        'Content-Length': pdfBuffer.length
      });
      return res.end(pdfBuffer);
    }

    if (pathname === '/api/forecast' && req.method === 'GET') {
      const today = getLocalDateStr();
      const targetParam = reqUrl.searchParams.get('targetDate');
      const targetDate = isValidDate(targetParam) && targetParam >= today ? targetParam : addDays(today, 1);
      const days = Math.min(30, Math.max(7, Number(reqUrl.searchParams.get('days')) || 14));

      const todayAnalysis = computeDailyAnalysis(today);
      const pastRows = db.prepare(
        'SELECT date, COALESCE(SUM(total), 0) AS rev, COUNT(*) AS orders FROM revenue_logs WHERE date <= ? GROUP BY date ORDER BY date ASC'
      ).all(today);

      const nonZeroPast = pastRows.filter(r => r.date < today);
      const historicalAvg = nonZeroPast.length > 0
        ? nonZeroPast.reduce((s, r) => s + r.rev, 0) / nonZeroPast.length
        : 5000;

      const todayRev = todayAnalysis.revenueOverview.todayRevenue;
      let momentum = 1.0;
      if (nonZeroPast.length >= 6) {
        const recent3 = nonZeroPast.slice(-3).reduce((s, r) => s + r.rev, 0) / 3;
        const earlier = nonZeroPast.slice(0, -3).reduce((s, r) => s + r.rev, 0) / (nonZeroPast.length - 3);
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

      const weekdayWeights = [1.15, 0.92, 0.94, 0.96, 1.0, 1.12, 1.22]; // Sun..Sat
      const predictForDate = (dStr) => {
        const [y, m, d] = dStr.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        const dow = dt.getDay();
        const weight = weekdayWeights[dow];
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

      return sendJson(res, 200, {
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
    }

    if (pathname === '/api/revenue' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const total = Number(body.total);
      const laborCost = Number(body.laborCost || 0);
      const dateStr = isValidDate(body.date) ? body.date : getLocalDateStr();
      const tableName = String(body.table || 'Walk-in');
      const itemsJson = JSON.stringify(body.items || []);

      if (Number.isNaN(total) || total < 0) {
        return sendJson(res, 400, { error: 'Valid positive total is required.' });
      }

      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO revenue_logs (date, table_name, total, labor_cost, items_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(dateStr, tableName, total, laborCost, itemsJson, now);

      return sendJson(res, 201, { message: 'Revenue recorded', date: dateStr, total });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'API endpoint not found' });
    }

    // Static file serving
    let filePath = pathname === '/' ? '/index.html' : pathname;
    filePath = path.normalize(filePath).replace(/^(\.\.[\/\\])+/, '');
    const fullPath = path.join(STATIC_DIR, filePath);

    if (!fullPath.startsWith(STATIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not Found');
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    console.error('Server error:', err);
    sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, () => {
  console.log(`SmartStock ERP Server running at http://localhost:${PORT}`);
});

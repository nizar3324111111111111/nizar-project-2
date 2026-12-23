// Zero-dependency PDF 1.4 generator for clean, printable Attendance Summary reports

function escapePdfText(str) {
  return String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function buildAttendanceSummaryPdf(summaryData, filterLabel) {
  const pages = [];
  let commands = [];
  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const margin = 40;
  let y = pageHeight - 48;

  const pushText = (text, x, yPos, font = 'F1', size = 10, color = '0.12 0.16 0.23') => {
    commands.push(`BT /${font} ${size} Tf ${color} rg 1 0 0 1 ${x.toFixed(2)} ${yPos.toFixed(2)} Tm (${escapePdfText(text)}) Tj ET`);
  };

  const pushRect = (x, yPos, w, h, fillRgb, strokeRgb = null) => {
    let op = 'f';
    if (fillRgb && strokeRgb) op = 'B';
    else if (!fillRgb && strokeRgb) op = 'S';
    const parts = [];
    if (fillRgb) parts.push(`${fillRgb} rg`);
    if (strokeRgb) parts.push(`${strokeRgb} RG 0.6 w`);
    parts.push(`${x.toFixed(2)} ${yPos.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${op}`);
    commands.push(parts.join(' '));
  };

  const drawHeader = () => {
    pushRect(0, pageHeight - 86, pageWidth, 86, '0.15 0.39 0.92');
    pushText('SmartStock Restaurant & Employee ERP', margin, pageHeight - 38, 'F2', 18, '1 1 1');
    pushText('Overall Attendance & Payroll Summary Report', margin, pageHeight - 58, 'F1', 11, '0.88 0.93 1');
    pushText(`Period: ${filterLabel}`, margin, pageHeight - 74, 'F1', 9.5, '0.88 0.93 1');
    pushText(`Generated: ${new Date().toISOString().slice(0, 10)}`, pageWidth - 155, pageHeight - 74, 'F1', 9.5, '0.88 0.93 1');
    y = pageHeight - 110;
  };

  const newPage = () => {
    if (commands.length > 0) pages.push(commands.join('\n'));
    commands = [];
    drawHeader();
  };

  drawHeader();

  // Summary KPI Boxes
  const kpis = [
    { label: 'Total Employees', value: String(summaryData.totalEmployees) },
    { label: 'Present Days', value: String(summaryData.totalPresentDays) },
    { label: 'Absent Days', value: String(summaryData.totalAbsentDays) },
    { label: 'Absent & Informed', value: String(summaryData.totalAbsentInformedDays) },
    { label: 'Attendance %', value: `${summaryData.attendancePercentage}%` },
    { label: 'Salary Deductions', value: `INR ${Number(summaryData.totalSalaryDeductions).toFixed(2)}` }
  ];

  const boxW = (pageWidth - margin * 2 - 20) / 3;
  const boxH = 44;
  kpis.forEach((kpi, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const bx = margin + col * (boxW + 10);
    const by = y - row * (boxH + 10) - boxH;
    pushRect(bx, by, boxW, boxH, '0.97 0.98 0.99', '0.89 0.91 0.94');
    pushText(kpi.label, bx + 10, by + 27, 'F1', 8.5, '0.39 0.45 0.55');
    pushText(kpi.value, bx + 10, by + 10, 'F2', 12, '0.12 0.16 0.23');
  });

  y -= (boxH * 2 + 32);

  // Employee-wise Table Header
  pushText('Employee-Wise Attendance & Payroll Details', margin, y, 'F2', 12, '0.12 0.16 0.23');
  y -= 18;

  const cols = [
    { label: 'Employee', x: margin + 4, w: 108 },
    { label: 'Dept / Role', x: margin + 114, w: 82 },
    { label: 'Pres', x: margin + 198, w: 32 },
    { label: 'Abs', x: margin + 232, w: 30 },
    { label: 'Inf', x: margin + 264, w: 30 },
    { label: 'Yr Inf', x: margin + 296, w: 46 },
    { label: 'Hrs/OT', x: margin + 344, w: 54 },
    { label: 'Deduction', x: margin + 400, w: 58 },
    { label: 'Net Pay', x: margin + 460, w: 55 }
  ];

  const drawTableHeader = () => {
    pushRect(margin, y - 18, pageWidth - margin * 2, 20, '0.94 0.96 0.98', '0.82 0.85 0.90');
    cols.forEach(c => pushText(c.label, c.x, y - 12, 'F2', 8.5, '0.20 0.25 0.33'));
    y -= 20;
  };

  drawTableHeader();

  summaryData.employeeSummary.forEach((emp, idx) => {
    if (y < 70) {
      newPage();
      drawTableHeader();
    }
    const rowH = 22;
    if (idx % 2 === 1) {
      pushRect(margin, y - rowH, pageWidth - margin * 2, rowH, '0.98 0.99 1.0', '0.91 0.93 0.96');
    } else {
      pushRect(margin, y - rowH, pageWidth - margin * 2, rowH, null, '0.91 0.93 0.96');
    }

    const rowY = y - 14;
    pushText(emp.name.slice(0, 18), cols[0].x, rowY, 'F2', 8.5);
    pushText(`${emp.department}`.slice(0, 14), cols[1].x, rowY, 'F1', 8);
    pushText(String(emp.presentDays), cols[2].x, rowY, 'F1', 8.5);
    pushText(String(emp.absentDays), cols[3].x, rowY, 'F1', 8.5);
    pushText(String(emp.absentInformedDays), cols[4].x, rowY, 'F1', 8.5);
    pushText(`${emp.absentInformedUsedYear}/10`, cols[5].x, rowY, 'F1', 8.5);
    pushText(`${emp.totalWorkingHours}h/${emp.overtimeHours}h`, cols[6].x, rowY, 'F1', 8);
    pushText(`${emp.salaryDeduction.toFixed(0)}`, cols[7].x, rowY, 'F1', 8.5, emp.salaryDeduction > 0 ? '0.85 0.15 0.15' : '0.12 0.16 0.23');
    pushText(`${emp.netPay.toFixed(0)}`, cols[8].x, rowY, 'F2', 8.5, '0.15 0.39 0.92');

    y -= rowH;
  });

  if (commands.length > 0) pages.push(commands.join('\n'));

  // Assemble PDF objects
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const pagesId = addObj(''); // placeholder
  const pageIds = [];

  for (const content of pages) {
    const stream = content;
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  return Buffer.from(pdf, 'utf8');
}

function buildDailySummaryPdf(analysis, dateSummary) {
  const summaryCompat = {
    totalEmployees: analysis.totalEmployees,
    totalPresentDays: analysis.presentCount,
    totalAbsentDays: analysis.absentCount,
    totalAbsentInformedDays: analysis.absentInformedCount,
    attendancePercentage: analysis.presentPct,
    totalSalaryDeductions: dateSummary.employeeDetails.reduce((s, e) => {
      if (e.status === 'absent') return s + e.baseSalary / 30;
      return s;
    }, 0),
    employeeSummary: dateSummary.employeeDetails.map(e => {
      const dailyWage = e.baseSalary / 30;
      const overtimeRate = (dailyWage / 8) * 1.5;
      const deduction = e.status === 'absent' ? dailyWage : 0;
      const bonus = (e.overtimeHours || 0) * overtimeRate;
      return {
        name: `${e.name} (${e.status})`,
        department: `${e.department} / ${e.shift}`,
        presentDays: e.status === 'present' ? 1 : 0,
        absentDays: e.status === 'absent' ? 1 : 0,
        absentInformedDays: e.status === 'absent_informed' ? 1 : 0,
        absentInformedUsedYear: e.absentInformedUsed,
        totalWorkingHours: e.workingHours || 0,
        overtimeHours: e.overtimeHours || 0,
        salaryDeduction: deduction,
        netPay: e.baseSalary - deduction + bonus
      };
    })
  };
  return buildAttendanceSummaryPdf(
    summaryCompat,
    `Daily Summary: ${analysis.date} | Revenue: INR ${analysis.revenueOverview.todayRevenue.toFixed(2)}`
  );
}

module.exports = { buildAttendanceSummaryPdf, buildDailySummaryPdf };

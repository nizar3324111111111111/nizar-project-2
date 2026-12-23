# SmartStock Restaurant & Employee ERP

**Live Demo:** https://nizar-project-2-production.up.railway.app/

Full-stack restaurant inventory, billing, employee attendance ERP, calendar summary, and sales forecasting system built with **React.js**, **Node.js**, **Express.js**, and **MySQL 8.0**.

## Key Features
- **Dashboard & Inventory Management:** Track ingredient stock levels, low-stock alerts, and menu items.
- **Billing System:** Create table orders with automatic stock deduction and real-time revenue logging to MySQL.
- **Employee ERP & Attendance:**
  - Interactive monthly calendar with Today / Selected highlights and attendance indicator dots.
  - Automatically selects the current date on login/load.
  - 3 attendance statuses: `Present`, `Absent` (salary deduction), and `Absent & Informed` (no salary deduction, 10/year limit with automatic yearly reset).
  - Overall Summary filterable by **Month**, **Year**, or **Date Range** with printable **Download as PDF**.
- **Daily Analysis:** Workforce logistics, late comers, early leavers, working hours, overtime, department/shift breakdowns, 7-day charts, and Revenue Overview.
- **Calendar Summary:** Click any date (from **Dec 1, 2026** onward) to view its complete daily summary, **Number of Sales**, **Most Sold Item**, and employee-wise details.
- **Forecasting Analysis:** Future date sales forecast driven by live revenue, historical trend momentum, attendance rate, and productivity.

## Tech Stack
- **Frontend:** React.js (HTML5, CSS3)
- **Backend:** Node.js, Express.js (`cors`, `dotenv`, `mysql2`)
- **Database:** MySQL 8.0 (`smartstock_erp`)

## Project Structure
```text
project 1/
├── backend/
│   ├── server.js          # Express REST API & static frontend server
│   ├── db.js              # MySQL pool, auto-schema init & seed data
│   ├── schema.sql         # Standalone MySQL schema
│   └── pdfGenerator.js    # Printable PDF generator
├── frontend/
│   ├── index.html         # React.js application
│   └── styles.css         # Responsive UI styles
├── .env.example           # Environment variable template
├── .gitignore
└── package.json
```

## Setup & Run Locally
1. Copy `.env.example` to `.env` and fill in your MySQL credentials:
   ```env
   PORT=8080
   DB_HOST=localhost
   DB_PORT=3306
   DB_USER=root
   DB_PASSWORD=your_mysql_password
   DB_NAME=smartstock_erp
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the server (auto-creates `smartstock_erp`, tables, and sample data):
   ```bash
   npm start
   ```
4. Open `http://localhost:8080`

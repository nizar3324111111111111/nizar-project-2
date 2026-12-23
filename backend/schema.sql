CREATE DATABASE IF NOT EXISTS smartstock_erp;
USE smartstock_erp;

CREATE TABLE IF NOT EXISTS employees (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  role VARCHAR(100) NOT NULL,
  department VARCHAR(80) NOT NULL DEFAULT 'Kitchen',
  shift VARCHAR(40) NOT NULL DEFAULT 'Morning',
  base_salary DECIMAL(10, 2) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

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
);

CREATE TABLE IF NOT EXISTS revenue_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  date DATE NOT NULL,
  table_name VARCHAR(64) NULL,
  total DECIMAL(10, 2) NOT NULL,
  labor_cost DECIMAL(10, 2) NOT NULL DEFAULT 0,
  items_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rev_date (date)
);

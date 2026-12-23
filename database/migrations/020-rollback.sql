-- ย้อนกลับ 020 — ลบตาราง trip และคอลัมน์ trip_id (ข้อมูล trip จะหาย: สำรองก่อน)
-- ledger เดิมไม่ถูกลบ เพียงตัดการอ้างอิง trip_id
ALTER TABLE refer_stock_movements DROP INDEX IF EXISTS idx_mv_trip, DROP COLUMN IF EXISTS trip_id;
DROP TABLE IF EXISTS refer_trip_equipment;
DROP TABLE IF EXISTS refer_trip_patients;
DROP TABLE IF EXISTS refer_trips;

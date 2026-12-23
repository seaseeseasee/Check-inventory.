-- ============================================================================
-- 021: Trip — เวร, ชื่อผู้ป่วย (ไม่บังคับ), และสถานะฟอร์มตรวจอุปกรณ์แบบเดียวกับหน้าเช็กปกติ
--
--   refer_trips.shift_code / shift_name          เวรที่นำส่ง (morning|afternoon|night — รหัสเดียวกับตรวจเช็กรอบเวร)
--   refer_trip_patients.patient_name             ชื่อ-นามสกุลผู้ป่วย NULL ได้ (ภารกิจเดิมที่ไม่มีชื่อใช้งานได้ตามปกติ)
--   refer_trip_equipment.line_state              สถานะฟอร์มรายการนั้น (JSON) ไว้กลับมาแก้ต่อได้เหมือนร่างของหน้าเช็กปกติ
--   refer_trip_equipment.lot_used                ใช้ไปรายล็อตตามชิ้นที่ตรวจ (JSON {lot_id: qty}) — NULL = ตัดแบบ FEFO
--
-- เพิ่มคอลัมน์ (NULL ได้) อย่างเดียว ไม่แก้/ลบข้อมูลเดิม รันซ้ำได้ — ต้องรันด้วย root:
--   docker exec -i emer-db-1 sh -c 'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < database/migrations/021-trip-shift-patient-name.sql
-- ============================================================================

ALTER TABLE refer_trips
  ADD COLUMN IF NOT EXISTS shift_code VARCHAR(20) NULL DEFAULT NULL COMMENT 'morning|afternoon|night' AFTER note,
  ADD COLUMN IF NOT EXISTS shift_name VARCHAR(100) NOT NULL DEFAULT '' AFTER shift_code;

ALTER TABLE refer_trip_patients
  ADD COLUMN IF NOT EXISTS patient_name VARCHAR(255) NULL DEFAULT NULL COMMENT 'ชื่อ-นามสกุลผู้ป่วย (ไม่บังคับ)' AFTER an;

ALTER TABLE refer_trip_equipment
  ADD COLUMN IF NOT EXISTS line_state MEDIUMTEXT NULL DEFAULT NULL AFTER note,
  ADD COLUMN IF NOT EXISTS lot_used TEXT NULL DEFAULT NULL AFTER line_state;

-- ย้อนกลับ 021 (ข้อมูลเวร/ชื่อผู้ป่วย/สถานะฟอร์มของ Trip จะหาย: สำรองก่อน)
ALTER TABLE refer_trip_equipment DROP COLUMN IF EXISTS lot_used, DROP COLUMN IF EXISTS line_state;
ALTER TABLE refer_trip_patients DROP COLUMN IF EXISTS patient_name;
ALTER TABLE refer_trips DROP COLUMN IF EXISTS shift_name, DROP COLUMN IF EXISTS shift_code;

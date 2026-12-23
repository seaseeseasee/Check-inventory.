-- ============================================================================
-- 020: ใช้งานรถ Refer (Trip) — บันทึกการนำรถออกรับ-ส่งผู้ป่วย + อุปกรณ์ที่ใช้รายผู้ป่วย (AN)
--
--   เพิ่มตารางใหม่ล้วน (CREATE TABLE IF NOT EXISTS) + เพิ่มคอลัมน์ trip_id (NULL ได้) ใน ledger เดิม
--   ไม่แก้/ลบข้อมูลเดิม — รันซ้ำได้
--   ตัดสต็อกผ่าน refer_stock_movements เดิม (type USE) โดยระบุ trip_id — ไม่สร้างตาราง stock ใหม่
--
--   สถานะ trip : IN_PROGRESS (ออกรถแล้ว) → RETURNED (รถกลับ รอตรวจอุปกรณ์) → COMPLETED (ปิดภารกิจ+ตัดสต็อกแล้ว)
--                หรือ CANCELLED (ยกเลิกก่อนปิด ไม่ตัดสต็อก)
--   สถานะ "ใช้งานรถ" ของรถแต่ละคันคำนวณจาก trips (ไม่เก็บซ้ำ) — รถ 1 คันมีหลาย trip พร้อมกันได้
--
-- ต้องรันด้วย root (บัญชีแอปไม่มีสิทธิ์ DDL — ดู 015):
--   docker exec -i emer-db-1 sh -c 'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < database/migrations/020-refer-trips.sql
-- ย้อนกลับ: database/migrations/020-rollback.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS refer_trips (
  id                 VARCHAR(100) NOT NULL COMMENT 'Trip ID',
  car_id             VARCHAR(100) NOT NULL,
  created_by_user_id VARCHAR(100) NULL DEFAULT NULL COMMENT 'เจ้าของภารกิจ (ผู้นำรถออก)',
  created_by_name    VARCHAR(255) NOT NULL DEFAULT '',
  status             ENUM('IN_PROGRESS','RETURNED','COMPLETED','CANCELLED') NOT NULL DEFAULT 'IN_PROGRESS',
  odo_before         INT NOT NULL COMMENT 'เลขไมล์ก่อนออก (กม.)',
  odo_after          INT NULL DEFAULT NULL COMMENT 'เลขไมล์เมื่อกลับ — ต้องไม่ต่ำกว่า odo_before',
  distance_km        INT NULL DEFAULT NULL COMMENT 'odo_after - odo_before (คำนวณที่ server)',
  departed_at        VARCHAR(40) NOT NULL COMMENT 'เวลาออก (server)',
  returned_at        VARCHAR(40) NULL DEFAULT NULL COMMENT 'เวลารถกลับ (server)',
  closed_at          VARCHAR(40) NULL DEFAULT NULL COMMENT 'เวลาปิดภารกิจ/ตัดสต็อก',
  note               VARCHAR(500) NOT NULL DEFAULT '',
  create_token       VARCHAR(64) NOT NULL COMMENT 'กันกดสร้างซ้ำ',
  created_at         VARCHAR(40) NOT NULL,
  updated_at         VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_trip_create_token (create_token),
  KEY idx_trip_car_status (car_id, status),
  KEY idx_trip_owner_status (created_by_user_id, status),
  KEY idx_trip_departed (departed_at),
  CONSTRAINT fk_trip_vehicle FOREIGN KEY (car_id) REFERENCES refer_vehicles (id),
  CONSTRAINT chk_trip_odo CHECK (odo_before >= 0 AND (odo_after IS NULL OR odo_after >= odo_before))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin COMMENT='Refer vehicle trips (one row per mission)';

CREATE TABLE IF NOT EXISTS refer_trip_patients (
  id         VARCHAR(100) NOT NULL,
  trip_id    VARCHAR(100) NOT NULL,
  hn         VARCHAR(20) NOT NULL,
  an         VARCHAR(20) NOT NULL,
  ward_id    VARCHAR(100) COLLATE utf8mb4_bin NULL DEFAULT NULL,
  ward_name  VARCHAR(255) NOT NULL DEFAULT '' COMMENT 'ชื่อวอร์ด ณ เวลาบันทึก (เก็บไว้แม้วอร์ดถูกลบ/เปลี่ยนชื่อ)',
  created_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_trip_patient_an (trip_id, an),
  KEY idx_trip_patient_an (an),
  KEY idx_trip_patient_hn (hn),
  KEY idx_trip_patient_ward (ward_id),
  CONSTRAINT fk_trip_patient_trip FOREIGN KEY (trip_id) REFERENCES refer_trips (id) ON DELETE CASCADE,
  CONSTRAINT fk_trip_patient_ward FOREIGN KEY (ward_id) REFERENCES refer_departments (id) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin COMMENT='Patients (HN/AN/Ward) of each trip';

CREATE TABLE IF NOT EXISTS refer_trip_equipment (
  id              VARCHAR(100) NOT NULL,
  trip_id         VARCHAR(100) NOT NULL,
  trip_patient_id VARCHAR(100) NOT NULL COMMENT 'อุปกรณ์ผูกกับผู้ป่วย (AN) ไม่ปะปนข้าม AN',
  item_id         VARCHAR(100) NOT NULL,
  item_name       VARCHAR(255) NOT NULL DEFAULT '' COMMENT 'ชื่อ ณ เวลาบันทึก',
  unit            VARCHAR(50) NOT NULL DEFAULT '',
  usage_kind      ENUM('not_used','used','partial','lost_damaged') NOT NULL DEFAULT 'not_used',
  qty_before      DECIMAL(10,2) NULL DEFAULT NULL COMMENT 'ยอดบนรถก่อนตัด (ตั้งตอนปิดภารกิจ)',
  qty_used        DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  qty_after       DECIMAL(10,2) NULL DEFAULT NULL COMMENT 'ยอดหลังตัด (ตั้งตอนปิดภารกิจ)',
  note            VARCHAR(500) NOT NULL DEFAULT '',
  updated_at      VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_trip_equipment (trip_patient_id, item_id),
  KEY idx_trip_equipment_trip (trip_id),
  KEY idx_trip_equipment_item (item_id),
  CONSTRAINT fk_trip_eq_trip FOREIGN KEY (trip_id) REFERENCES refer_trips (id) ON DELETE CASCADE,
  CONSTRAINT fk_trip_eq_patient FOREIGN KEY (trip_patient_id) REFERENCES refer_trip_patients (id) ON DELETE CASCADE,
  CONSTRAINT fk_trip_eq_item FOREIGN KEY (item_id) REFERENCES refer_items (id),
  CONSTRAINT chk_trip_eq_qty CHECK (qty_used >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin COMMENT='Equipment used per patient per trip';

-- ledger เดิม: ระบุว่าการตัดนี้มาจาก trip ไหน (NULL = ไม่เกี่ยวกับ trip)
ALTER TABLE refer_stock_movements
  ADD COLUMN IF NOT EXISTS trip_id VARCHAR(100) NULL DEFAULT NULL COMMENT 'refer_trips.id ที่เป็นต้นเหตุ' AFTER batch_id,
  ADD INDEX IF NOT EXISTS idx_mv_trip (trip_id);

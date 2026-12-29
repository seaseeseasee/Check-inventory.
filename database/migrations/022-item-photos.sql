-- ============================================================================
-- 022: รูปอุปกรณ์ประจำรถ (1 รูปต่อ 1 อุปกรณ์) — เพิ่มที่หน้าจัดการรถ แสดงในหน้าตรวจเช็ก
--
--   เก็บในฐานข้อมูล (ไม่ใช่ไฟล์) จึงติดไปกับการสำรอง/กู้คืนฐานข้อมูลเดิม และไม่ต้องเปิดสิทธิ์เขียนไฟล์เพิ่ม
--   แยกตารางจาก refer_items เพราะโค้ดเดิม SELECT * จากตารางนั้น (ไม่ให้ลากไฟล์รูปไปด้วยทุกครั้ง)
--   ลบอุปกรณ์ = รูปถูกลบตาม
--
-- สร้างตารางใหม่อย่างเดียว ไม่แก้/ลบข้อมูลเดิม รันซ้ำได้ — ต้องรันด้วย root:
--   docker exec -i emer-db-1 sh -c 'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < database/migrations/022-item-photos.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS refer_item_photos (
  item_id    VARCHAR(100) NOT NULL,
  mime       VARCHAR(20) NOT NULL COMMENT 'image/jpeg|image/png|image/webp',
  image      MEDIUMBLOB NOT NULL COMMENT 'รูปใหญ่ (ย่อจากหน้าเว็บก่อนส่ง)',
  thumb      MEDIUMBLOB NOT NULL COMMENT 'รูปย่อสำหรับรายการ',
  updated_at VARCHAR(40) NOT NULL,
  updated_by VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (item_id),
  CONSTRAINT fk_item_photo_item FOREIGN KEY (item_id) REFERENCES refer_items (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin COMMENT='Vehicle item photos';

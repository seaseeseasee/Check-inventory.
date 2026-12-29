# Ambulance Refer Checklist System - Version 5

ระบบตรวจเช็ครถพยาบาล (Ambulance Refer Checklist) เวอร์ชัน 5 พร้อมระบบเบิก-เติมอุปกรณ์ครบวงจร

## โครงสร้างโปรเจกต์

```
refer-system/
├── app/                    # Application Logic
│   ├── Config/             # Configuration classes
│   ├── Controllers/        # HTTP Controllers
│   ├── Helpers/            # Helper classes
│   ├── Middleware/         # HTTP Middleware
│   ├── Models/             # Data Models
│   └── Services/           # Business Logic Services
├── config/                 # Configuration files
│   ├── app.php
│   ├── database.php
│   └── bootstrap.php
├── database/               # Database files
│   ├── migrations/         # SQL Migrations
│   └── seeds/              # Seed data
├── public/                 # Web Document Root
│   ├── index.php           # Entry point
│   ├── .htaccess           # Apache config
│   └── assets/             # Compiled assets
├── resources/              # Frontend Resources
│   ├── assets/
│   │   ├── css/            # Stylesheets
│   │   └── js/             # JavaScript modules
│   └── views/              # View templates
│       ├── layouts/        # Layout templates
│       ├── components/     # Reusable components
│       └── pages/          # Page templates
├── routes/                 # Route definitions
│   └── web.php
├── storage/                # Storage
│   ├── logs/
│   └── backups/
├── tests/                  # Test files
├── vendor/                 # Composer dependencies
├── .env.example            # Environment template
└── README.md
```

## การติดตั้ง

### 1. เตรียมสิ่งที่จำเป็น
- PHP 8.1+ with PDO MySQL
- MySQL 8.0+ หรือ MariaDB 10.5+
- Apache 2.4+ หรือ Nginx
- ไม่ต้องใช้ Composer — ระบบใช้ autoloader เขียนเองที่ `vendor/autoload.php` (ดูคอมเมนต์ในไฟล์)

### 2. Clone และตั้งค่า
```bash
git clone <repository>
cd emer
cp .env.example .env
# แก้ไข .env ให้ตรงกับสภาพแวดล้อม (ดูคีย์ทั้งหมดใน .env.example)
```

### 3. สร้างฐานข้อมูล

**ฐานข้อมูลใหม่ (ยังไม่มีข้อมูลเลย):** `schema.sql` รวม migration 001–009 ไว้แล้ว ต้องรัน 010 ขึ้นไปต่อ
(015, 018, 019 ให้สิทธิ์แก่บัญชี `refer_app`@`%` — ต้องสร้างบัญชีนี้ก่อน)
```bash
mysql -u root -p < database/schema.sql
mysql -u root -p refer_system < database/seed.sql   # ข้อมูลตัวอย่าง ไม่บังคับ
# รัน 010 ขึ้นไปตามลำดับ (ไม่รวมไฟล์ rollback และ 012b) หยุดทันทีถ้ามี error
ls database/migrations/0[1-9][0-9]-*.sql | grep -v rollback | xargs cat | mysql --default-character-set=utf8mb4 -u root -p refer_system
```

**ฐานข้อมูลที่มีข้อมูลอยู่แล้ว (อัปเกรด):** สำรองก่อน แล้วรันเฉพาะไฟล์ใหม่ที่ยังไม่เคยรัน ทีละไฟล์ตามลำดับเลข
```bash
mysqldump -u root -p --single-transaction --routines --triggers refer_system > backup-before-migration.sql
mysql --default-character-set=utf8mb4 -u root -p refer_system < database/migrations/022-item-photos.sql   # ตัวอย่าง
```

> **ห้ามรัน `database/migrations/*.sql` ทั้งโฟลเดอร์** เพราะมีไฟล์ที่ลบหรือล้างข้อมูลรวมอยู่ด้วย
> - `*-rollback.sql` ลบตารางและคอลัมน์ (`017-rollback.sql` ลบฐาน `refer_logs` ทั้งฐาน, `022-rollback.sql` ลบรูปทั้งหมด)
> - `012b-reset-vehicle-stock.sql` ล้างสต็อกบนรถทุกคัน
>
> ถ้าฐานหรือบัญชีบนเซิร์ฟเวอร์ไม่ได้ชื่อ `refer_system` / `refer_app` ต้องแก้ชื่อใน 015, 017, 018 และ 019 ก่อนรัน

### 4. ตั้งค่า Web Server
- Document Root: `public/`
- เปิดใช้งาน mod_rewrite (Apache) หรือ config rewrite rules (Nginx)

### 5. สร้างผู้ใช้แอดมินคนแรก
ระบบยืนยันตัวตนด้วยตาราง `refer_users` (ไม่ใช่ตัวแปร `PASSWORD_HASH` ใน .env ที่เป็นของ
เวอร์ชันเก่าและไม่มีโค้ดอ่านแล้ว) ฐานข้อมูลใหม่ยังไม่มีผู้ใช้เลย ต้อง insert แถวแรกด้วยมือ
ก่อนจึงจะ login เข้าไปสร้างผู้ใช้อื่นต่อจากหน้าแอดมินได้:
```bash
php -r "echo password_hash(readline('Password: '), PASSWORD_DEFAULT), PHP_EOL;"
```
```sql
INSERT INTO refer_users (id, username, password_hash, full_name, role, active, created_at, updated_at)
VALUES ('usr-admin-001', 'admin', '<ค่า hash จากคำสั่งข้างบน>', 'System Administrator', 'admin', 1,
        NOW(), NOW());
```

## รันด้วย Docker

แยกจาก XAMPP โดยสมบูรณ์ (ฐานข้อมูลอยู่ใน volume ของ Docker เอง) มี 3 containers ที่ทำงานประจำ:

```
Browser ─127.0.0.1:8080─▶ frontend (nginx) ── /assets/* เสิร์ฟเอง
                              │ / และ /api/*  (network "edge")
                              ▼
                          backend (PHP 8.5 + Apache, Document Root = public/)
                              │ (network "data" — internal)
                              ▼
                          db (MariaDB 10.11)
```

- `frontend` — container เดียวที่เปิด port; เสิร์ฟ CSS/JS/รูปจาก `resources/assets` และ proxy
  หน้าเว็บ + API ไป backend (ต้องอยู่ origin เดียวกัน เพราะหน้าเว็บฝัง CSRF token จาก session
  และ cookie เป็น `SameSite=Strict`) — ไฟล์อยู่ที่ `docker/frontend/`
- `backend` — ไม่เปิด port ออก host; รับ IP จริงของผู้ใช้จาก nginx ผ่าน `mod_remoteip`
- `db` — เข้าถึงได้จาก backend (และ phpMyAdmin) เท่านั้น
- `phpmyadmin` — เครื่องมือ ไม่ใช่ส่วนของแอป อยู่ใน profile `tools` เปิดเฉพาะตอนใช้

### 1. ตั้งค่า
```bash
cp .env.docker.example .env
```
แก้ใน `.env` อย่างน้อย:
- `DB_PASSWORD` กับ `MYSQL_PASSWORD` — ต้องเป็นค่าเดียวกัน
- `MYSQL_ROOT_PASSWORD`
- `APP_PORT` / `PHPMYADMIN_PORT` ถ้า 8080/8081 ถูกใช้อยู่ (และแก้ `APP_URL`, `APP_ORIGIN` ให้ตรง port)
- `DB_HOST` ต้องเป็น `db` (ชื่อ service) ไม่ใช่ `localhost`

### 2. เริ่มระบบ
```bash
docker compose up -d --build
docker compose ps        # frontend, backend, db ต้องขึ้น (healthy)
```
- เว็บ: http://localhost:8080
- phpMyAdmin (เปิดเมื่อต้องการ): `docker compose --profile tools up -d phpmyadmin` แล้วเข้า
  http://localhost:8081 (login ด้วย `MYSQL_USER` / `MYSQL_PASSWORD`); ปิดด้วย `docker compose stop phpmyadmin`
- port ผูกกับ `127.0.0.1` เท่านั้น — เข้าได้จากเครื่องนี้เครื่องเดียว; `db` ไม่เปิด port ออกนอก Docker

ครั้งแรกที่ volume ว่าง MariaDB จะรัน `database/schema.sql` แล้วตามด้วย `database/seed.sql`
ให้อัตโนมัติ จากนั้นสร้างผู้ใช้แอดมินคนแรกตามข้อ 5 ด้านบน (ใช้ phpMyAdmin หรือ
`docker compose exec db mariadb -u root -p refer_system`)

### 3. ข้อควรรู้
- **โค้ดถูก copy เข้า image ไม่ได้ mount** — แก้โค้ดแล้วต้อง `docker compose up -d --build` ทุกครั้ง
  (build ทั้ง frontend และ backend พร้อมกัน — `?v=` ของ asset คำนวณจากไฟล์ใน backend)
- **schema/seed รันแค่ตอน volume ว่าง** — แก้ `schema.sql`/`seed.sql` ทีหลังจะไม่มีผลกับฐานข้อมูลเดิม
  ต้องรัน migration เองผ่าน phpMyAdmin หรือ reset ทั้งหมดด้วย `docker compose down -v`
  (**ลบข้อมูลทั้งหมด**)
- healthcheck ของ `backend` ใช้ `docker/healthcheck.php` (รันผ่าน CLI เช็คว่าเว็บตอบ และ login DB ได้);
  `frontend` เช็คที่ `/healthz` ของ nginx
- ดู log: `docker compose logs -f frontend backend`
- หยุดระบบ: `docker compose down` (ข้อมูลยังอยู่ใน volume `db_data`) — **ห้ามใส่ `-v`**
- **บัญชี DB ของแอปมีสิทธิ์แค่ SELECT/INSERT/UPDATE/DELETE** (migration 015) — migration ใหม่ต้องรันด้วย root:
  `docker exec -i emer-db-1 sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < database/migrations/0xx-....sql`
- phpMyAdmin เปิดเฉพาะตอนใช้ แล้ว `docker compose stop phpmyadmin` ทันที
- container ทำงานแบบ hardening (cap_drop ALL, no-new-privileges, read-only filesystem สำหรับ frontend/backend)
  — ถ้าเพิ่มฟีเจอร์ที่ต้องเขียนไฟล์ ให้เขียนใน `storage/` (volume) เท่านั้น
- ไฟล์ backup ฐานข้อมูลเก็บนอกโปรเจกต์ (ห้ามเก็บใน `storage/backups/` หรือใต้ htdocs)

### ความปลอดภัยฝั่งหน้าเว็บ (CSP)
- `script-src 'self'` — **ห้ามใส่ `<script>` inline หรือ `onclick="..."`** (เบราว์เซอร์จะไม่รัน)
- ปุ่มที่เรียกฟังก์ชัน global ให้ใช้ `data-call="ชื่อฟังก์ชัน"` และ `data-arg="ค่า"` (ถ้ามี)
  เช่น `<button data-call="dashboardPage.viewRestock" data-arg="${UI.escape(id)}">` — ตัวกระจาย event อยู่ที่
  `resources/assets/js/core/shell.js` (ฟังก์ชันต้องอยู่บน `window`)

### Session / การเข้าสู่ระบบ
- ทุก request ตรวจสถานะบัญชีจากฐานข้อมูล: ปิดใช้งาน / เปลี่ยนบทบาท / รีเซ็ตหรือเปลี่ยนรหัสผ่าน มีผลทันที
  (เปลี่ยนรหัสผ่าน = session อื่นของบัญชีนั้นหลุดทั้งหมด)
- ไม่มีการใช้งานเกิน `SESSION_IDLE_MINUTES` (ค่าเริ่มต้น 120) ต้องเข้าสู่ระบบใหม่; อายุสูงสุด 8 ชม.
- ลองรหัสผิด: 10 ครั้ง/บัญชี หรือ 30 ครั้ง/IP ใน 15 นาที → ล็อกชั่วคราว (429)
- การเปลี่ยนแปลงบัญชีถูกบันทึกในตาราง `refer_audit_log` (migration 014)

## การพัฒนา

### โครงสร้าง Backend
- **Controllers**: รับ Request, เรียก Service, ส่ง Response
- **Services**: Business Logic, Transaction Management
- **Models**: Database Operations (Active Record pattern)
- **Middleware**: Auth, CSRF, Role-based access

### โครงสร้าง Frontend
- **Core**: API Client, Auth, UI Utilities
- **Components**: Modal, Alert, Table
- **Pages**: Page-specific logic

### เพิ่มหน้าใหม่
1. สร้าง Controller ใน `app/Controllers/`
2. สร้าง View ใน `resources/views/pages/`
3. เพิ่ม Route ใน `routes/web.php`
4. เพิ่ม CSS/JS ตามต้องการ

## ยอดอุปกรณ์บนรถ / ตรวจเช็คตามเวร / เติมของ (migration 010)

ไม่มีคลังสต็อกกลางแล้ว (`/api/stock*` ถูกถอด; ตาราง `refer_stock_items`/`refer_stock_transactions` คงไว้แต่ไม่ถูกใช้)
ทุกการเปลี่ยนยอดผ่าน `App\Services\VehicleStockService` ใน transaction เดียวกับงานนั้นเสมอ

| ข้อมูล | ตาราง | หมายเหตุ |
|---|---|---|
| ประเภทอุปกรณ์ | `refer_items.item_type` | `box` กล่อง/Lot, `piece` รายชิ้น, `electric` เครื่องไฟฟ้า |
| ยอดของสิ้นเปลือง | `refer_item_lots` | แหล่งข้อมูลหลัก; `refer_items.current_qty` = SUM(Lot) (sync อัตโนมัติ) |
| เครื่องไฟฟ้า | `refer_item_units` | สถานะพร้อม/ไม่พร้อม + แบต 1-4 ขีด รายเครื่อง — ไม่ตัดสต๊อค |
| Ledger | `refer_stock_movements` | INIT/USE/REFILL/ADJUST/REVERSAL ทุก Lot ที่ถูกแตะ |
| รอบตรวจ | `refer_checks` | UNIQUE (รถ, `check_date`, `shift_code`) — เช้า 08-16 / บ่าย 16-24 / ดึก 00-08 |
| ประวัติแก้รอบตรวจ | `refer_check_history` | สำเนาก่อนแก้ทุก revision |
| การเติม 1 ครั้ง | `refer_refill_batches` | `client_token` UNIQUE กันกดซ้ำ |

- ตรวจเช็ค: กรอก "ใช้ไป" → ยืนยัน "ครบถ้วน" หรือกรอก "นับได้จริง" + หมายเหตุ (= ผิดปกติ); ตัดยอดแบบ FEFO
- แก้รอบเดิม: ย้อนผลจาก ledger แล้วคำนวณใหม่ → ไม่หักซ้ำ
- เติมของ: ต้องระบุวันหมดอายุทุก Lot, ห้ามของหมดอายุ, ปิดยอดใน "รายการรอเติม" ของรถคันนั้นอัตโนมัติ
- กระทบยอด: `VehicleStockService::reconcile()` (ถูกเรียกก่อน commit ทุกครั้ง — ไม่ตรงจะ rollback)
- ย้อนกลับ migration: `database/migrations/010-rollback.sql` (สำรองฐานข้อมูลก่อนเสมอ)

## API Endpoints

### Authentication
- `POST /api/auth/login` - เข้าสู่ระบบ
- `POST /api/auth/logout` - ออกจากระบบ
- `GET /api/auth/me` - ตรวจสอบ session

### Dashboard
- `GET /api/dashboard` - ข้อมูลสรุป
- `GET /api/dashboard/stats` - สถิติ

### Nurses
- `GET /api/nurses` - รายชื่อพยาบาล
- `POST /api/nurses` - เพิ่มพยาบาล
- `PUT /api/nurses/{id}` - แก้ไขพยาบาล
- `DELETE /api/nurses/{id}` - ปิดใช้งานพยาบาล

### Vehicles
- `GET /api/vehicles` - รายชื่อรถ
- `GET /api/vehicles/{id}` - รายละเอียดรถ + อุปกรณ์
- `PUT /api/items/{id}` - แก้ไขอุปกรณ์
- `POST /api/vehicles/{id}/items` - เพิ่มอุปกรณ์

### Inspections
- `GET /api/inspections` - ประวัติการตรวจ
- `GET /api/inspections/{id}` - รายละเอียดการตรวจ
- `POST /api/inspections/start` - เริ่มตรวจใหม่
- `PUT /api/inspections/draft` - บันทึกร่าง
- `POST /api/inspections/submit` - ส่งผลตรวจ

### Restock (เส้นทางปัจจุบันที่ใช้งานจริง — ดู routes/web.php)
- `GET /api/staff/restock` / `GET /api/staff/restock/my` - รายการคำขอ (ของเจ้าหน้าที่/ที่รับผิดชอบ)
- `GET /api/staff/restock/{id}` - รายละเอียดคำขอ
- `POST /api/staff/restock/{id}/start` - เริ่มดำเนินการ (PENDING → IN_PROGRESS)
- `POST /api/staff/restock/{id}/restock` - บันทึกจ่าย/เติม (ตัดคลังกลางจริง)
- `POST /api/staff/restock/{id}/complete` - ปิดงาน (→ COMPLETED)
- `POST /api/staff/restock/{id}/cancel` - ยกเลิกคำขอ
- `GET /api/admin/restock` / `GET /api/admin/restock/stats` - มุมมองแอดมิน
- `POST /api/admin/restock/{id}/assign` / `.../unassign` - มอบหมาย/ถอนมอบหมายเจ้าหน้าที่
- `GET /api/restock`, `GET /api/restock/{id}`, `POST /api/restock/{id}/cancel` - เส้นทางเก่า (ยังใช้ได้)
- **หมายเหตุ:** `POST /api/restock/draft|submit|issue|fill|fulfil` ที่เคยมีในเอกสารรุ่นก่อนถูกถอดออกจากโค้ดจริงแล้ว (ยิงแล้วได้ 500) — ไม่มี client เรียกใช้อีกต่อไป

### Stock (คลังสต็อกกลาง)
- `GET /api/stock` - ภาพรวมคลัง
- `GET /api/stock/transactions` - ประวัติความเคลื่อนไหว
- `POST /api/stock/{id}/receive` - รับของเข้าคลัง
- `POST /api/stock/{id}/adjust` - ปรับยอด/ขั้นต่ำ

### Departments (ทะเบียนวอร์ด)
- `GET /api/departments` - รายการวอร์ด (ทุก role ที่ login แล้ว)
- `POST /api/departments` / `PUT /api/departments/{id}` / `DELETE /api/departments/{id}` - จัดการวอร์ด (admin เท่านั้น)

### History
- `GET /api/history/inspections` - ประวัติการตรวจ (มี filter)
- `GET /api/history/restock` - ประวัติการเบิก-เติม (มี filter)

## ระบบ Log & Audit Trail (migration 017–019)

Log ทุกประเภทเก็บในฐานแยก `refer_logs` (MariaDB ตัวเดิม) — บัญชีแอปมีแค่ SELECT/INSERT จึงแก้/ลบ log ย้อนหลังไม่ได้
ดูได้ที่แท็บ **Log** (admin ที่ได้รับสิทธิ์ `logs.view`) — ให้สิทธิ์ admin คนอื่นที่แท็บย่อย "สิทธิ์ผู้ดู Log"

| ประเภท | ตัวอย่าง |
|---|---|
| auth | login สำเร็จ/ไม่สำเร็จ, logout, session หมดอายุ, เปลี่ยน/รีเซ็ตรหัสผ่าน |
| audit | เพิ่ม/แก้/ลบ ผู้ใช้ พยาบาล รถ อุปกรณ์ วอร์ด ผลตรวจ การเติมของ ล็อต — เก็บค่าก่อน/หลัง + hash chain |
| security | 401/403/404/429, ไล่เดารหัส, JSON ผิดรูป, เปลี่ยนสิทธิ์ |
| system | DB error, exception, fatal, ยอดคงเหลือไม่สอดคล้อง, archive ล้มเหลว |
| data_access | เปิดดูรายชื่อ/ผลตรวจ, เข้าหน้า Log, ค้นหา, ส่งออก, ดาวน์โหลด archive |

ไม่บันทึกรหัสผ่าน/token/session (ตัดทิ้งที่ `LogSanitizer`) — เขียน log ไม่ได้ระบบหลักยังทำงานต่อ และเก็บลง `storage/logs/fallback-*.log`

**ตรวจ hash chain** (รวมส่วนที่อยู่ใน archive):
```bash
docker compose exec -u www-data backend php bin/logs-verify.php
```

### Archive (ย้าย log เก่าออกจากฐานข้อมูล)
- เก็บใน DB 90 วัน (`LOG_RETENTION_DAYS`) — เดือนที่เก่ากว่านั้นทั้งเดือนย้ายเป็น `storage/logs/archive/<ประเภท>/<ปี>/<ประเภท>_<ปี>_<เดือน>.json.gz`
  พร้อม SHA-256 และสำเนาที่ `/var/log-archive-backup` (volume `log_archive_backup` — production ควรเปลี่ยนเป็น bind mount ไปดิสก์/NAS อื่น)
- ไฟล์เก็บ 5 ปี (`LOG_ARCHIVE_RETENTION_YEARS`) แล้วทำลายพร้อมบันทึก
- ผิดพลาดขั้นใด = ไม่ลบข้อมูลต้นฉบับ, แจ้งเตือน CRITICAL + แถบเตือนในหน้า Log, รันซ้ำได้ (ทำต่อจากเดิม)
- ใช้บัญชี `refer_log_archiver` (บัญชีเดียวที่ลบ log ได้) — รหัสอยู่ใน `.env.archiver` บนเครื่อง host เท่านั้น
  (ไม่อยู่ใน `.env` ที่เว็บอ่าน, ไม่เข้า image, git ไม่ track) ส่งเข้า container ทาง stdin

ตั้งค่าครั้งแรก:
```bash
# 1) ตั้งรหัส + ปลดล็อกบัญชี (root)
docker exec -i emer-db-1 sh -c 'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD"' <<< "ALTER USER refer_log_archiver@'%' IDENTIFIED BY '<รหัสยาวสุ่ม>' ACCOUNT UNLOCK;"
# 2) เก็บรหัสไว้ที่ host
echo "LOG_ARCHIVER_PASSWORD=<รหัสเดียวกัน>" > .env.archiver
# 3) ลองแบบไม่เขียน/ไม่ลบ
powershell -File bin/run-log-archive.ps1 -DryRun      # Windows
sh bin/run-log-archive.sh --dry-run                   # Linux
```
ตั้งเวลาเดือนละครั้ง (รันซ้ำได้ปลอดภัย):
```
schtasks /Create /TN "emer-log-archive" /SC MONTHLY /D 1 /ST 02:00 /TR "powershell -NoProfile -ExecutionPolicy Bypass -File <path>\bin\run-log-archive.ps1"
# Linux crontab:  0 2 1 * * /path/to/emer/bin/run-log-archive.sh >> /path/to/emer/storage/logs/archive-cron.txt 2>&1
```
ผลแต่ละรอบดูได้ที่แท็บ Log → Archive (ค้นหา Log เก่าในไฟล์ได้โดยไม่ต้องนำกลับเข้า DB) และไฟล์ `storage/logs/archive-run-*.txt`

## การทดสอบ

> หมายเหตุ (2026-10-19): `tests/test-php.php`, `tests/test-restock.php`,
> `tests/mock-server.mjs` และไฟล์สนับสนุนของมัน (`check-build.mjs`, `inject-assets.mjs`,
> `index.template.html`) ถูกลบไปแล้ว — ไฟล์เหล่านี้ทดสอบ/จำลอง `public/api.php`
> (ระบบ flat-file state รุ่นเก่าที่ถูกแทนที่ด้วย `app/Controllers` + `app/Services` +
> `app/Models` ทั้งหมดแล้ว และตัว `public/api.php` ก็ถูกลบไปด้วย) ยังไม่มีชุดทดสอบอัตโนมัติ
> สำหรับโค้ดสถาปัตยกรรมปัจจุบัน — เป็นงานค้างที่ควรทำก่อนแก้ business logic ส่วน
> stock/restock ต่อไป (ดู Roadmap P2 ในรายงานตรวจสอบ)

## การ Deploy

### Production Checklist
- [ ] `APP_DEBUG=false` ใน .env
- [ ] ใช้ HTTPS เท่านั้น
- [ ] ตั้งค่า `APP_ORIGIN` ให้ถูกต้อง
- [ ] จำกัดสิทธิ์ไฟล์: `chmod 750 storage/ config/`
- [ ] ตั้งค่า PHP OPcache
- [ ] ตั้งค่า Database Connection Pooling
- [ ] Backup ฐานข้อมูลอัตโนมัติ

## Rollback Procedure

หากพบปัญหาหลัง Deploy:

1. **Code Rollback**: `git checkout <previous-tag>`
2. **Database Rollback**: 
   - ไม่ต้อง rollback migration (CREATE TABLE IF NOT EXISTS)
   - หากมีข้อมูลใหม่ ให้ export → import กลับ
3. **Config Rollback**: คืนค่า .env เดิม
4. **Clear Cache**: `rm -rf storage/cache/*` (ถ้ามี)

## License

Proprietary - สำหรับใช้งานภายในองค์กรเท่านั้น
## ใช้งานรถ Refer (Trip) — migration 020

- แท็บ "ใช้งานรถ Refer": นำรถออก (HN/AN ตัวเลข 9 หลัก + Ward + เลขไมล์) → รถกลับ → ตรวจอุปกรณ์ที่ใช้รายผู้ป่วย → สรุป → ปิดการออกรีเฟอร์ (ตัดสต็อกอัตโนมัติ) → รายงานเต็มจอสำหรับสแกน
- ตาราง `refer_trips`, `refer_trip_patients`, `refer_trip_equipment` + คอลัมน์ `trip_id` ใน `refer_stock_movements` (ใช้ ledger เดิม ไม่มีตารางสต็อกใหม่)
- รัน migration ด้วย root (ดูหัวไฟล์ `database/migrations/020-refer-trips.sql`) — ย้อนกลับ: `020-rollback.sql`
- migration `021-trip-shift-patient-name.sql` (เวร, ชื่อผู้ป่วยแบบ NULL ได้, ร่างผลตรวจอุปกรณ์ต่อ AN) — ย้อนกลับ: `021-rollback.sql`
- ชื่อหน่วยงานบนรายงาน: ตั้งตัวแปร `ORG_NAME` ใน `.env` (ไม่ตั้ง = แสดง "โรงพยาบาล")
- รูปแบบ HN/AN แก้ที่ค่าคงที่ `TripService::HN_PATTERN` / `AN_PATTERN` และ `HN_AN_RE` ใน `resources/assets/js/pages/trips.js`

## รูปอุปกรณ์ — migration 022

- เพิ่ม/เปลี่ยน/ลบรูปที่หน้า "ข้อมูลรถ" (เปิดการ์ดอุปกรณ์ → รูปอุปกรณ์, เฉพาะ admin) แสดงเป็นรูปย่อในหน้าตรวจเช็กและหน้าตรวจอุปกรณ์หลังรถกลับ กดเพื่อขยาย
- คัดลอกอุปกรณ์จากรถคันอื่น (รวมตอนเพิ่มรถใหม่) รูปติดไปด้วย เป็นคนละชุดกัน แก้หรือลบของคันหนึ่งไม่กระทบอีกคัน
- เก็บในตาราง `refer_item_photos` — ย้อนกลับ: `022-rollback.sql` (ยังไม่รัน migration = ระบบเดิมใช้งานได้ปกติ แค่ไม่มีรูป)

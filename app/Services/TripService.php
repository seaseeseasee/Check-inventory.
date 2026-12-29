<?php
declare(strict_types=1);

namespace App\Services;

use App\Config\Database;
use App\Exceptions\ApiException;
use App\Models\Department;
use App\Models\Item;
use App\Models\StockMovement;
use App\Models\Trip;
use App\Models\TripEquipment;
use App\Models\TripPatient;
use App\Models\Vehicle;
use App\Services\Logging\LogService;

/**
 * ใช้งานรถ Refer — ภารกิจ (Trip) รายผู้ป่วย (AN) + อุปกรณ์ที่ใช้ + ตัดสต็อกตอนปิดภารกิจ
 *
 * หลักการ:
 *   - 1 รถมีได้หลาย trip พร้อมกัน; trip หนึ่งผูก รถ + ผู้บันทึก + ผู้ป่วย (HN/AN/Ward) ด้วย Trip ID ไม่ซ้ำ
 *   - ตัดสต็อกที่ close() เท่านั้น ผ่าน VehicleStockService::consume (FEFO, ห้ามติดลบ) ใน transaction เดียวกับการปิดภารกิจ
 *   - ปิดซ้ำ = คืนผลเดิม ไม่ตัดซ้ำ (ล็อคแถว trip + ตรวจสถานะ)
 *   - ยอด/สถานะทุกอย่างคำนวณที่ server ไม่เชื่อค่าจาก client
 */
class TripService
{
    /** รูปแบบ HN/AN ตามที่ รพ. กำหนด: ตัวเลข 9 หลัก (แก้ที่เดียว) */
    public const HN_PATTERN = '/^\d{9}$/';
    public const AN_PATTERN = '/^\d{9}$/';
    public const MAX_ODO = 9999999;

    public const USAGES = ['not_used', 'used', 'partial', 'lost_damaged'];

    private const STATUS_LABEL = [
        Trip::IN_PROGRESS => 'กำลังใช้งาน',
        Trip::RETURNED => 'รอตรวจสอบอุปกรณ์หลังกลับ',
        Trip::COMPLETED => 'เสร็จสิ้นการออกรีเฟอร์',
        Trip::CANCELLED => 'ยกเลิก',
    ];

    private Trip $trips;
    private TripPatient $patients;
    private TripEquipment $equipment;
    private Vehicle $vehicles;
    private Item $items;
    private Department $departments;
    private VehicleStockService $stock;
    private InspectionService $inspection;

    public function __construct()
    {
        $this->trips = new Trip();
        $this->patients = new TripPatient();
        $this->equipment = new TripEquipment();
        $this->vehicles = new Vehicle();
        $this->items = new Item();
        $this->departments = new Department();
        $this->stock = new VehicleStockService();
        $this->inspection = new InspectionService();
    }

    // ==================== อ่าน ====================

    /** รถ Refer ทั้งหมด + สถานะการใช้งาน (คำนวณจาก trip ที่ยังเปิด) */
    public function vehicles(): array
    {
        $db = Database::getConnection();
        $cars = $db->query("SELECT id, name, plate, brand_model, status, odometer_initial FROM refer_vehicles WHERE vehicle_type = 'refer' ORDER BY name, id")->fetchAll();
        $counts = $this->trips->openCountsByCar();
        $lastOdo = [];
        foreach ($db->query("SELECT car_id, MAX(COALESCE(odo_after, odo_before)) AS odo FROM refer_trips WHERE status <> 'CANCELLED' GROUP BY car_id")->fetchAll() as $r) {
            $lastOdo[(string)$r['car_id']] = (int)$r['odo'];
        }
        $out = [];
        foreach ($cars as $c) {
            $id = (string)$c['id'];
            $inProgress = (int)($counts[$id][Trip::IN_PROGRESS] ?? 0);
            $returned = (int)($counts[$id][Trip::RETURNED] ?? 0);
            $usable = (string)$c['status'] !== 'disabled';
            $state = !$usable ? 'unavailable' : ($inProgress > 0 ? 'in_use' : ($returned > 0 ? 'awaiting_check' : 'available'));
            $out[] = [
                'id' => $id,
                'name' => (string)$c['name'],
                'plate' => (string)($c['plate'] ?? ''),
                'brand_model' => (string)($c['brand_model'] ?? ''),
                'vehicle_status' => (string)$c['status'],
                'usable' => $usable,
                'state' => $state,
                'state_label' => ['available' => 'พร้อมใช้งาน', 'in_use' => 'กำลังใช้งาน', 'awaiting_check' => 'รอการตรวจสอบอุปกรณ์หลังกลับ', 'unavailable' => 'งดใช้งาน'][$state],
                'in_progress' => $inProgress,
                'awaiting_check' => $returned,
                'last_odometer' => $lastOdo[$id] ?? ($c['odometer_initial'] !== null ? (int)$c['odometer_initial'] : null),
            ];
        }
        return $out;
    }

    /**
     * รายการภารกิจ (staff เห็นเฉพาะของตนเอง, admin เห็นทั้งหมด)
     * filters: status (IN_PROGRESS|RETURNED|COMPLETED|CANCELLED|open), car_id, an, hn, ward_id, from, to (Y-m-d เวลาไทย), user_id (admin)
     */
    public function list(array $filters, array $user): array
    {
        $db = Database::getConnection();
        $where = [];
        $args = [];

        if (!self::isAdmin($user)) {
            $where[] = 't.created_by_user_id = ?';
            $args[] = (string)($user['id'] ?? '');
        } elseif (!empty($filters['user_id'])) {
            $where[] = 't.created_by_user_id = ?';
            $args[] = (string)$filters['user_id'];
        }

        $status = (string)($filters['status'] ?? '');
        if ($status === 'open') {
            $where[] = "t.status IN ('IN_PROGRESS','RETURNED')";
        } elseif (in_array($status, array_keys(self::STATUS_LABEL), true)) {
            $where[] = 't.status = ?';
            $args[] = $status;
        }
        if (!empty($filters['car_id'])) {
            $where[] = 't.car_id = ?';
            $args[] = (string)$filters['car_id'];
        }
        foreach (['an', 'hn'] as $f) {
            $v = trim((string)($filters[$f] ?? ''));
            if ($v !== '') {
                if (!preg_match('/^\d{1,20}$/', $v)) {
                    throw new ApiException(strtoupper($f) . ' ต้องเป็นตัวเลข', 422);
                }
                $where[] = "EXISTS (SELECT 1 FROM refer_trip_patients p WHERE p.trip_id = t.id AND p.{$f} LIKE ?)";
                $args[] = $v . '%';
            }
        }
        if (!empty($filters['ward_id'])) {
            $where[] = 'EXISTS (SELECT 1 FROM refer_trip_patients p WHERE p.trip_id = t.id AND p.ward_id = ?)';
            $args[] = (string)$filters['ward_id'];
        }
        if (!empty($filters['from'])) {
            $where[] = 't.departed_at >= ?';
            $args[] = self::dayStartUtc(self::requireDate((string)$filters['from'], 'วันที่เริ่มต้น'));
        }
        if (!empty($filters['to'])) {
            $where[] = 't.departed_at < ?';
            $args[] = self::dayStartUtc(self::requireDate((string)$filters['to'], 'วันที่สิ้นสุด'), 1);
        }

        $limit = max(1, min((int)($filters['limit'] ?? 100), 200));
        $offset = max(0, (int)($filters['offset'] ?? 0));
        $sql = "SELECT t.*, v.name AS car_name, v.plate AS car_plate
                  FROM refer_trips t JOIN refer_vehicles v ON v.id = t.car_id"
            . ($where ? ' WHERE ' . implode(' AND ', $where) : '')
            . " ORDER BY t.departed_at DESC, t.id DESC LIMIT {$limit} OFFSET {$offset}";
        $stmt = $db->prepare($sql);
        $stmt->execute($args);
        $rows = $stmt->fetchAll();

        $byTrip = $this->patientsFor(array_column($rows, 'id'));
        return array_map(fn($r) => $this->present($r, $byTrip[(string)$r['id']] ?? [], $user), $rows);
    }

    /** รายละเอียด 1 ภารกิจ + ผู้ป่วย + อุปกรณ์ที่บันทึกไว้ + รายการอุปกรณ์บนรถ (ใช้ตอนตรวจอุปกรณ์) */
    public function get(string $id, array $user): array
    {
        $trip = $this->requireTrip($id);
        $this->assertAccess($trip, $user);
        return $this->detail($trip, $user);
    }

    // ==================== เขียน ====================

    /** นำรถออก — สร้างภารกิจ IN_PROGRESS (create_token กันกดซ้ำ) */
    public function create(array $input, array $user): array
    {
        $token = trim((string)($input['client_token'] ?? ''));
        if (!preg_match('/^[A-Za-z0-9_-]{16,64}$/', $token)) {
            throw new ApiException('คำขอไม่สมบูรณ์ (ไม่มีรหัสกันบันทึกซ้ำ) กรุณาโหลดหน้าใหม่', 422);
        }
        $existing = $this->trips->findByToken($token);
        if ($existing) {
            $this->assertAccess($existing, $user);
            return $this->detail($existing, $user) + ['duplicate' => true];
        }

        $carId = trim((string)($input['car_id'] ?? ''));
        $odo = self::parseOdo($input['odo_before'] ?? null, 'เลขไมล์ก่อนออกเดินทาง');
        $patient = self::parsePatientInput((array)($input['patient'] ?? []));
        $shift = self::resolveShift($input['shift_code'] ?? null);
        $note = mb_substr(trim((string)($input['note'] ?? '')), 0, 500);

        $userId = (string)($user['id'] ?? '');
        $userName = (string)($user['full_name'] ?? '');
        $now = VehicleStockService::now();
        $tripId = 'trip-' . generate_id();

        $db = Database::getConnection();
        $db->beginTransaction();
        try {
            $vehicle = $this->vehicles->lockById($carId);
            if (!$vehicle || (string)($vehicle['vehicle_type'] ?? 'refer') !== Vehicle::TYPE_REFER) {
                throw new ApiException('ไม่พบรถ Refer ที่เลือก', 404);
            }
            if ((string)$vehicle['status'] === 'disabled') {
                throw new ApiException('รถคันนี้ถูกงดใช้งาน — นำออกไม่ได้', 409, ['code' => 'VEHICLE_DISABLED']);
            }
            $ward = $this->resolveWard($patient['ward_id']);

            // AN เดียวกันห้ามมีสองภารกิจที่ยังเปิดอยู่ (กันบันทึกผู้ป่วยซ้ำ)
            $dup = $db->prepare("SELECT t.id FROM refer_trip_patients p JOIN refer_trips t ON t.id = p.trip_id WHERE p.an = ? AND t.status IN ('IN_PROGRESS','RETURNED') LIMIT 1");
            $dup->execute([$patient['an']]);
            if ($dup->fetchColumn()) {
                throw new ApiException('AN นี้มีการออกรีเฟอร์ที่ยังไม่ปิดอยู่แล้ว — เปิดการออกรีเฟอร์เดิมจากรายการ', 409, ['code' => 'AN_OPEN']);
            }

            try {
                $this->trips->create([
                    'id' => $tripId, 'car_id' => $carId, 'created_by_user_id' => $userId ?: null, 'created_by_name' => $userName,
                    'status' => Trip::IN_PROGRESS, 'odo_before' => $odo, 'departed_at' => $now, 'note' => $note,
                    'shift_code' => $shift['code'], 'shift_name' => $shift['name'],
                    'create_token' => $token, 'created_at' => $now, 'updated_at' => $now,
                ]);
            } catch (\PDOException $e) {
                if (stripos($e->getMessage(), 'uk_trip_create_token') !== false) {
                    $db->rollBack();
                    $again = $this->trips->findByToken($token);
                    if ($again) {
                        return $this->detail($again, $user) + ['duplicate' => true];
                    }
                }
                throw $e;
            }
            $this->patients->create([
                'id' => 'tp-' . generate_id(), 'trip_id' => $tripId, 'hn' => $patient['hn'], 'an' => $patient['an'], 'patient_name' => $patient['patient_name'],
                'ward_id' => $ward['id'], 'ward_name' => $ward['name'], 'created_at' => $now,
            ]);
            $db->commit();
        } catch (\Throwable $e) {
            if ($db->inTransaction()) {
                $db->rollBack();
            }
            throw $e;
        }

        LogService::audit('trip.create', 'trip', 'refer_trip', $tripId, null, [
            'car_id' => $carId, 'odo_before' => $odo, 'an' => $patient['an'], 'ward' => $ward['name'], 'shift' => $shift['code'],
        ], ['description' => 'นำรถ Refer ออก ' . (($vehicle['plate'] ?? '') ?: $vehicle['name']) . ' (AN ' . $patient['an'] . ')']);

        return $this->detail($this->requireTrip($tripId), $user) + ['duplicate' => false];
    }

    /** รถกลับ — บันทึกไมล์/เวลากลับ → RETURNED (แก้ไขซ้ำได้จนกว่าจะปิดภารกิจ) */
    public function recordReturn(string $id, array $input, array $user): array
    {
        $db = Database::getConnection();
        $db->beginTransaction();
        try {
            $trip = $this->lockTrip($id);
            $this->assertAccess($trip, $user);
            if (!in_array($trip['status'], Trip::OPEN, true)) {
                throw new ApiException('การออกรีเฟอร์ครั้งนี้ปิดหรือยกเลิกไปแล้ว', 409, ['code' => 'TRIP_CLOSED']);
            }
            $after = self::parseOdo($input['odo_after'] ?? null, 'เลขไมล์เมื่อรถกลับ');
            if ($after < (int)$trip['odo_before']) {
                throw new ApiException('เลขไมล์เมื่อกลับต้องไม่ต่ำกว่าเลขไมล์ก่อนออก (' . $trip['odo_before'] . ')', 422);
            }
            $now = VehicleStockService::now();
            $shiftUpdate = [];
            if (!empty($input['shift_code'])) {
                $sh = self::resolveShift($input['shift_code']);
                $shiftUpdate = ['shift_code' => $sh['code'], 'shift_name' => $sh['name']];
            }
            $this->trips->update($id, $shiftUpdate + [
                'status' => Trip::RETURNED, 'odo_after' => $after, 'distance_km' => $after - (int)$trip['odo_before'],
                'returned_at' => $trip['returned_at'] ?: $now,
                'note' => array_key_exists('note', $input) ? mb_substr(trim((string)$input['note']), 0, 500) : $trip['note'],
                'updated_at' => $now,
            ]);
            $db->commit();
        } catch (\Throwable $e) {
            if ($db->inTransaction()) {
                $db->rollBack();
            }
            throw $e;
        }
        LogService::audit('trip.return', 'trip', 'refer_trip', $id, ['status' => $trip['status'], 'odo_after' => $trip['odo_after']], [
            'status' => Trip::RETURNED, 'odo_after' => $after, 'distance_km' => $after - (int)$trip['odo_before'],
        ], ['description' => 'บันทึกรถกลับ ระยะทาง ' . ($after - (int)$trip['odo_before']) . ' กม.']);
        return $this->get($id, $user);
    }

    /**
     * บันทึกร่างผลตรวจอุปกรณ์ของผู้ป่วย 1 ราย — รูปแบบบรรทัดเดียวกับร่างหน้าเช็กปกติ (id, used, confirmed, lot_used, note, units)
     * แทนที่รายการเดิมของผู้ป่วยรายนั้นทั้งชุด; ไม่ตัดสต็อก ไม่แตะเครื่อง/ล็อต/ประวัติตรวจเช็กรอบเวร
     * @param array $input {patient_id?, results:[...]}
     */
    public function saveEquipment(string $id, array $input, array $user): array
    {
        $db = Database::getConnection();
        $db->beginTransaction();
        try {
            $trip = $this->lockTrip($id);
            $this->assertAccess($trip, $user);
            if ($trip['status'] !== Trip::RETURNED) {
                throw new ApiException($trip['status'] === Trip::IN_PROGRESS
                    ? 'ต้องบันทึกรถกลับก่อน จึงตรวจอุปกรณ์ได้'
                    : 'การออกรีเฟอร์ครั้งนี้ปิดหรือยกเลิกไปแล้ว แก้ไขรายการอุปกรณ์ไม่ได้', 409, ['code' => 'TRIP_STATE']);
            }
            $patient = $this->resolvePatient($id, (string)($input['patient_id'] ?? ''));
            $lines = $this->cleanLines((array)($input['results'] ?? []), (string)$trip['car_id']);

            $this->equipment->deleteByPatient((string)$patient['id']);
            $now = VehicleStockService::now();
            foreach ($lines as $l) {
                $this->equipment->create([
                    'id' => 'te-' . generate_id(), 'trip_id' => $id, 'trip_patient_id' => (string)$patient['id'],
                    'item_id' => $l['item_id'], 'item_name' => $l['item_name'], 'unit' => $l['unit'],
                    'usage_kind' => $l['usage'], 'qty_used' => $l['qty_used'], 'note' => $l['note'],
                    'line_state' => json_encode($l['state'], JSON_UNESCAPED_UNICODE),
                    'lot_used' => $l['state']['lot_used'] ? json_encode($l['state']['lot_used']) : null,
                    'updated_at' => $now,
                ]);
            }
            $this->trips->update($id, ['updated_at' => $now]);
            $db->commit();
        } catch (\Throwable $e) {
            if ($db->inTransaction()) {
                $db->rollBack();
            }
            throw $e;
        }
        LogService::audit('trip.equipment_draft', 'trip', 'refer_trip', $id, null, [
            'an' => $patient['an'], 'lines' => count($lines),
        ], ['description' => 'บันทึกร่างอุปกรณ์ที่ใช้ AN ' . $patient['an']]);
        return $this->get($id, $user);
    }

    /**
     * ยืนยันการใช้อุปกรณ์และปิดภารกิจ — บันทึก + ตัดสต็อก + COMPLETED ใน transaction เดียว
     * เรียกซ้ำ (ปิดไปแล้ว) = คืนผลเดิมโดยไม่ตัดซ้ำ
     */
    public function close(string $id, array $user): array
    {
        $db = Database::getConnection();
        $db->beginTransaction();
        $usedSummary = [];
        try {
            $trip = $this->lockTrip($id);
            $this->assertAccess($trip, $user);
            if ($trip['status'] === Trip::COMPLETED) {
                $db->rollBack();
                return $this->get($id, $user) + ['already_closed' => true];
            }
            if ($trip['status'] !== Trip::RETURNED) {
                throw new ApiException($trip['status'] === Trip::IN_PROGRESS
                    ? 'ต้องบันทึกรถกลับก่อนปิดการออกรีเฟอร์' : 'การออกรีเฟอร์ครั้งนี้ถูกยกเลิกแล้ว', 409, ['code' => 'TRIP_STATE']);
            }

            $carId = (string)$trip['car_id'];
            $now = VehicleStockService::now();
            $userId = (string)($user['id'] ?? '');
            $userName = (string)($user['full_name'] ?? '');
            $patients = $this->patients->byTrip($id);
            $saved = $this->equipment->byTrip($id);

            // ล็อคอุปกรณ์ทั้งหมดของรถ (ลำดับ id คงที่ กัน deadlock) แล้วอ่านยอดจริงจากฐานข้อมูล
            $active = $this->items->getActiveByVehicle($carId);
            $locked = [];
            foreach ($this->items->lockByIds(array_column($active, 'id')) as $row) {
                $locked[(string)$row['id']] = $row;
            }
            // ล็อคอุปกรณ์ที่มีบันทึกไว้แต่ถูกปิดใช้ภายหลังด้วย
            $extra = array_values(array_diff(array_unique(array_column($saved, 'item_id')), array_keys($locked)));
            foreach ($this->items->lockByIds($extra) as $row) {
                $locked[(string)$row['id']] = $row;
            }

            $touched = [];
            foreach ($patients as $p) {
                $pid = (string)$p['id'];
                $mine = array_values(array_filter($saved, fn($e) => (string)$e['trip_patient_id'] === $pid));
                $payload = [];
                foreach ($mine as $e) {
                    $st = json_decode((string)($e['line_state'] ?? ''), true);
                    if (is_array($st)) {
                        $payload[] = $st;
                    }
                }
                // ฟอร์ม + กติกาตรวจเดียวกับหน้าเช็กปกติ (evaluateLine) — ตรวจครบทุกรายการก่อนปิดภารกิจ
                $forms = $this->inspection->buildForm($carId, null, null);
                $rawById = [];
                foreach ($payload as $line) {
                    $rawById[(string)$line['id']] = $line;
                }
                $evals = [];
                $errors = [];
                foreach ($forms as $form) {
                    $raw = $rawById[$form['id']] ?? null;
                    if ($raw === null) {
                        $errors[] = $form['name'] . ': ยังไม่ได้ตรวจ';
                        continue;
                    }
                    $eval = InspectionService::evaluateLine($form, $raw, $locked[$form['id']] ?? []);
                    if ($eval['result'] === InspectionService::RESULT_PENDING) {
                        $errors[] = $eval['error'];
                        continue;
                    }
                    $evals[$form['id']] = ['form' => $form, 'eval' => $eval, 'raw' => $raw];
                }
                if ($errors) {
                    throw new ApiException('ยังตรวจอุปกรณ์ไม่ครบ ' . count($errors) . ' รายการ', 422, ['errors' => array_slice($errors, 0, 20)]);
                }

                foreach ($evals as $itemId => $x) {
                    $item = $locked[$itemId] ?? null;
                    if (!$item) {
                        continue;
                    }
                    $eval = $x['eval'];
                    $isUnit = in_array($x['form']['item_type'], VehicleStockService::UNIT_TYPES, true);
                    $before = $this->currentQty($itemId);
                    $qty = 0.0;
                    $usage = 'not_used';
                    $note = (string)($eval['note'] ?? '');
                    if ($isUnit) {
                        // เครื่องรายตัว: บันทึกผลตรวจเป็นข้อมูลของภารกิจเท่านั้น — ไม่เขียนสถานะเครื่อง/สต็อกของรถ
                        if (!empty($eval['replace'])) {
                            $usage = 'lost_damaged';
                            $note = trim($note . ' ' . implode('; ', $eval['replace']));
                        }
                    } elseif (empty($eval['not_stocked']) && (float)($eval['used'] ?? 0) > 0) {
                        $qty = round((float)$eval['used'], 2);
                        $usage = 'used';
                        $ctxMv = ['trip_id' => $id, 'by_user_id' => $userId ?: null, 'by_name' => $userName, 'at' => $now,
                            'reason' => 'ใช้กับผู้ป่วย AN ' . $p['an'] . ' (Trip ' . $id . ')' . ($note !== '' ? ' — ' . $note : '')];
                        if (!empty($eval['lot_used'])) {
                            foreach ($eval['lot_used'] as $lotId => $lotQty) {
                                $this->stock->changeLotById($item, (string)$lotId, -(float)$lotQty, StockMovement::TYPE_USE, $ctxMv);
                            }
                        } else {
                            $this->stock->consume($item, $qty, StockMovement::TYPE_USE, $ctxMv);
                        }
                        $touched[$itemId] = true;
                        $usedSummary[] = ['item_id' => $itemId, 'name' => (string)$item['name'], 'an' => (string)$p['an'], 'qty' => $qty];
                    }
                    $after = $this->currentQty($itemId);
                    $row = [
                        'trip_id' => $id, 'trip_patient_id' => $pid, 'item_id' => $itemId, 'item_name' => (string)$item['name'],
                        'unit' => (string)($item['unit'] ?? ''), 'usage_kind' => $usage, 'qty_before' => $before, 'qty_used' => $qty,
                        'qty_after' => $after, 'note' => mb_substr($note, 0, 500), 'line_state' => json_encode($x['raw'], JSON_UNESCAPED_UNICODE),
                        'lot_used' => !empty($eval['lot_used']) ? json_encode($eval['lot_used']) : null, 'updated_at' => $now,
                    ];
                    $existing = null;
                    foreach ($mine as $e) {
                        if ((string)$e['item_id'] === $itemId) {
                            $existing = $e;
                            break;
                        }
                    }
                    if ($existing) {
                        $this->equipment->update((string)$existing['id'], $row);
                    } else {
                        $this->equipment->create(['id' => 'te-' . generate_id()] + $row);
                    }
                }
            }

            // ยอดที่แตะต้องไม่สอดคล้อง → ยกเลิกทั้งหมด (ไม่ปิดภารกิจโดยสต็อกผิด)
            if ($touched) {
                $issues = array_values(array_filter($this->stock->reconcile($carId), fn($i) => isset($touched[(string)$i['id']])));
                if ($issues) {
                    LogService::system('system.reconcile_failed', 'ยอดคงเหลือไม่สอดคล้องหลังปิดการออกรีเฟอร์ — ยกเลิกการบันทึก', 'ERROR', [
                        'module' => 'trip', 'record_type' => 'refer_trip', 'record_id' => $id,
                        'context' => ['issues' => array_slice($issues, 0, 20)],
                    ]);
                    throw new \RuntimeException('ยอดคงเหลือไม่สอดคล้องกันหลังคำนวณ ระบบยกเลิกการบันทึกเพื่อป้องกันข้อมูลผิด');
                }
            }

            $this->trips->update($id, ['status' => Trip::COMPLETED, 'closed_at' => $now, 'updated_at' => $now]);
            $db->commit();
        } catch (\Throwable $e) {
            if ($db->inTransaction()) {
                $db->rollBack();
            }
            throw $e;
        }

        LogService::audit('trip.close', 'trip', 'refer_trip', $id, ['status' => Trip::RETURNED], [
            'status' => Trip::COMPLETED, 'used' => array_slice($usedSummary, 0, 50),
        ], ['description' => 'ปิดการออกรีเฟอร์และตัดสต็อก ' . count($usedSummary) . ' รายการ']);
        return $this->get($id, $user) + ['already_closed' => false];
    }

    /** ยกเลิกภารกิจที่ยังไม่ปิด (ไม่ตัดสต็อก) */
    public function cancel(string $id, array $input, array $user): array
    {
        $reason = mb_substr(trim((string)($input['reason'] ?? '')), 0, 300);
        if ($reason === '') {
            throw new ApiException('กรุณาระบุเหตุผลที่ยกเลิก', 422);
        }
        $db = Database::getConnection();
        $db->beginTransaction();
        try {
            $trip = $this->lockTrip($id);
            $this->assertAccess($trip, $user);
            if (!in_array($trip['status'], Trip::OPEN, true)) {
                throw new ApiException('ยกเลิกได้เฉพาะการออกรีเฟอร์ที่ยังไม่ปิด', 409, ['code' => 'TRIP_STATE']);
            }
            $now = VehicleStockService::now();
            $this->trips->update($id, [
                'status' => Trip::CANCELLED, 'closed_at' => $now, 'updated_at' => $now,
                'note' => mb_substr(trim($trip['note'] . ' [ยกเลิก: ' . $reason . ']'), 0, 500),
            ]);
            $db->commit();
        } catch (\Throwable $e) {
            if ($db->inTransaction()) {
                $db->rollBack();
            }
            throw $e;
        }
        LogService::audit('trip.cancel', 'trip', 'refer_trip', $id, ['status' => $trip['status']], ['status' => Trip::CANCELLED, 'reason' => $reason],
            ['description' => 'ยกเลิกการออกรีเฟอร์']);
        return $this->get($id, $user);
    }

    /** ข้อมูลรายงานของภารกิจที่ปิดแล้ว (อ่านอย่างเดียว — ไม่แตะสต็อก) */
    public function report(string $id, array $user): array
    {
        $trip = $this->requireTrip($id);
        $this->assertAccess($trip, $user);
        if ($trip['status'] !== Trip::COMPLETED) {
            throw new ApiException('รายงานมีเมื่อปิดการออกรีเฟอร์แล้วเท่านั้น', 409, ['code' => 'TRIP_STATE']);
        }
        $car = $this->vehicles->find((string)$trip['car_id']) ?? [];
        $patients = $this->patients->byTrip($id);
        $equipment = $this->equipment->byTrip($id);
        $out = [];
        foreach ($patients as $p) {
            $used = [];
            $unused = [];
            foreach ($equipment as $e) {
                if ((string)$e['trip_patient_id'] !== (string)$p['id']) {
                    continue;
                }
                $row = [
                    'item_id' => (string)$e['item_id'], 'name' => (string)$e['item_name'], 'unit' => (string)$e['unit'],
                    'usage' => (string)$e['usage_kind'], 'qty_used' => (float)$e['qty_used'],
                    'qty_before' => $e['qty_before'] !== null ? (float)$e['qty_before'] : null,
                    'qty_after' => $e['qty_after'] !== null ? (float)$e['qty_after'] : null, 'note' => (string)$e['note'],
                ];
                if ($e['usage_kind'] === 'not_used') {
                    $unused[] = $row['name'];
                } else {
                    $used[] = $row;
                }
            }
            $out[] = ['hn' => (string)$p['hn'], 'an' => (string)$p['an'], 'ward' => (string)$p['ward_name'], 'patient_name' => ($p['patient_name'] ?? null) !== null && trim((string)$p['patient_name']) !== '' ? (string)$p['patient_name'] : null, 'used' => $used, 'unused' => $unused];
        }
        return [
            'org_name' => (string)($_ENV['ORG_NAME'] ?? getenv('ORG_NAME') ?: ''),
            'title' => 'รายงานการใช้อุปกรณ์รถ Refer',
            'trip_id' => $id,
            'car' => ['id' => (string)$trip['car_id'], 'name' => (string)($car['name'] ?? ''), 'plate' => (string)($car['plate'] ?? '')],
            'departed_at' => (string)$trip['departed_at'], 'returned_at' => $trip['returned_at'],
            'odo_before' => (int)$trip['odo_before'], 'odo_after' => $trip['odo_after'] !== null ? (int)$trip['odo_after'] : null,
            'distance_km' => $trip['distance_km'] !== null ? (int)$trip['distance_km'] : null,
            'shift_code' => $trip['shift_code'] ?? null, 'shift_name' => (string)($trip['shift_name'] ?? ''),
            'recorded_by' => (string)$trip['created_by_name'], 'closed_at' => $trip['closed_at'], 'note' => (string)$trip['note'],
            'patients' => $out,
        ];
    }

    // ==================== ภายใน ====================

    private static function isAdmin(array $user): bool
    {
        return ($user['role'] ?? '') === 'admin';
    }

    private function requireTrip(string $id): array
    {
        $trip = $id !== '' ? $this->trips->find($id) : null;
        if (!$trip) {
            throw new ApiException('ไม่พบการออกรีเฟอร์', 404);
        }
        return $trip;
    }

    private function lockTrip(string $id): array
    {
        $trip = $id !== '' ? $this->trips->lockById($id) : null;
        if (!$trip) {
            throw new ApiException('ไม่พบการออกรีเฟอร์', 404);
        }
        return $trip;
    }

    /** เจ้าของภารกิจหรือ admin เท่านั้น (ไม่บอกว่ามีอยู่จริงเมื่อไม่มีสิทธิ์ ใช้ 403) */
    private function assertAccess(array $trip, array $user): void
    {
        if (self::isAdmin($user)) {
            return;
        }
        $uid = (string)($user['id'] ?? '');
        if ($uid === '' || (string)($trip['created_by_user_id'] ?? '') !== $uid) {
            throw new ApiException('ไม่มีสิทธิ์เข้าถึงการออกรีเฟอร์ครั้งนี้ — เฉพาะผู้บันทึกการออกรีเฟอร์หรือผู้ดูแลระบบ', 403);
        }
    }

    private function currentQty(string $itemId): float
    {
        $stmt = Database::getConnection()->prepare('SELECT current_qty FROM refer_items WHERE id = ?');
        $stmt->execute([$itemId]);
        return round((float)$stmt->fetchColumn(), 2);
    }

    private static function parseOdo(mixed $raw, string $label): int
    {
        if ($raw === null || $raw === '' || !preg_match('/^\d{1,7}$/', (string)$raw)) {
            throw new ApiException("{$label} ต้องเป็นตัวเลขจำนวนเต็ม (0–" . self::MAX_ODO . ')', 422);
        }
        return (int)$raw;
    }

    private static function parsePatientInput(array $p): array
    {
        $hn = trim((string)($p['hn'] ?? ''));
        $an = trim((string)($p['an'] ?? ''));
        $errors = [];
        if (!preg_match(self::HN_PATTERN, $hn)) {
            $errors[] = 'HN ต้องเป็นตัวเลข 9 หลัก';
        }
        if (!preg_match(self::AN_PATTERN, $an)) {
            $errors[] = 'AN ต้องเป็นตัวเลข 9 หลัก';
        }
        $name = trim((string)($p['patient_name'] ?? ''));
        if (mb_strlen($name) > 255) {
            $errors[] = 'ชื่อผู้ป่วยยาวเกิน 255 ตัวอักษร';
        }
        $wardId = trim((string)($p['ward_id'] ?? ''));
        if ($wardId === '') {
            $errors[] = 'กรุณาเลือก Ward';
        }
        if ($errors) {
            throw new ApiException(implode(' / ', $errors), 422);
        }
        return ['hn' => $hn, 'an' => $an, 'ward_id' => $wardId, 'patient_name' => $name !== '' ? $name : null];
    }

    private function resolveWard(string $wardId): array
    {
        $ward = $this->departments->find($wardId);
        if (!$ward || empty($ward['active'])) {
            throw new ApiException('ไม่พบ Ward ที่เลือก (หรือถูกปิดใช้งาน)', 422);
        }
        return ['id' => (string)$ward['id'], 'name' => (string)$ward['name']];
    }

    private function resolvePatient(string $tripId, string $patientId): array
    {
        $list = $this->patients->byTrip($tripId);
        if ($patientId === '') {
            if (count($list) === 1) {
                return $list[0];
            }
            throw new ApiException('ต้องระบุผู้ป่วย (patient_id)', 422);
        }
        foreach ($list as $p) {
            if ((string)$p['id'] === $patientId) {
                return $p;
            }
        }
        throw new ApiException('ผู้ป่วยไม่อยู่ในการออกรีเฟอร์ครั้งนี้', 422);
    }

    /**
     * ทำความสะอาดบรรทัดผลตรวจจาก client (เหมือน InspectionService::saveDraft) — เก็บเฉพาะอุปกรณ์ที่อยู่บนรถคันนี้
     * ชื่อ/หน่วย/ยอดอ่านจากฐานข้อมูลเอง ไม่เชื่อค่าที่ส่งมา
     */
    private function cleanLines(array $raw, string $carId): array
    {
        $byId = [];
        foreach ($this->items->getActiveByVehicle($carId) as $it) {
            $byId[(string)$it['id']] = $it;
        }
        $out = [];
        foreach (array_slice($raw, 0, 500) as $line) {
            if (!is_array($line) || !isset($line['id']) || !isset($byId[(string)$line['id']])) {
                continue;
            }
            $item = $byId[(string)$line['id']];
            $units = is_array($line['units'] ?? null) ? array_slice($line['units'], 0, 50) : [];
            $lotUsed = is_array($line['lot_used'] ?? null) ? array_slice($line['lot_used'], 0, 100, true) : null;
            $state = [
                'id' => (string)$item['id'],
                'used' => $line['used'] ?? null,
                'confirmed' => !empty($line['confirmed']),
                'actual' => null,
                'note' => mb_substr((string)($line['note'] ?? ''), 0, 500),
                'units' => $units,
                'condition' => '',
                'lot_used' => $lotUsed,
                'lot_usage' => null,
                'lot_counts' => null,
            ];
            $notReady = array_filter($units, fn($u) => is_array($u) && in_array((string)($u['status'] ?? ''), ['not_ready', 'no_power'], true));
            $consumable = VehicleStockService::isConsumable($item);
            $qty = 0.0;
            if ($consumable) {
                $qty = $lotUsed ? array_sum(array_map(fn($v) => is_numeric($v) ? max(0.0, (float)$v) : 0.0, $lotUsed))
                    : (is_numeric($state['used']) ? max(0.0, (float)$state['used']) : 0.0);
                $qty = round($qty, 2);
            }
            $usage = $qty > 0 ? 'used' : ($notReady ? 'lost_damaged' : 'not_used');
            $out[] = ['item_id' => (string)$item['id'], 'item_name' => (string)$item['name'], 'unit' => (string)($item['unit'] ?? ''),
                'usage' => $usage, 'qty_used' => $qty, 'note' => $state['note'], 'state' => $state];
        }
        return $out;
    }

    private static function resolveShift(mixed $code): array
    {
        $code = trim((string)($code ?? ''));
        if ($code === '') {
            $code = InspectionService::currentShift()['shift_code'];
        }
        if (!isset(InspectionService::SHIFTS[$code])) {
            throw new ApiException('เวรไม่ถูกต้อง (เช้า / บ่าย / ดึก)', 422);
        }
        return ['code' => $code, 'name' => InspectionService::shiftName($code)];
    }

    private function patientsFor(array $tripIds): array
    {
        if (!$tripIds) {
            return [];
        }
        $in = implode(',', array_fill(0, count($tripIds), '?'));
        $stmt = Database::getConnection()->prepare("SELECT * FROM refer_trip_patients WHERE trip_id IN ({$in}) ORDER BY created_at, id");
        $stmt->execute(array_values($tripIds));
        $out = [];
        foreach ($stmt->fetchAll() as $p) {
            $out[(string)$p['trip_id']][] = $p;
        }
        return $out;
    }

    private function present(array $t, array $patients, array $user): array
    {
        $mine = self::isAdmin($user) || (string)($t['created_by_user_id'] ?? '') === (string)($user['id'] ?? '');
        return [
            'id' => (string)$t['id'],
            'car_id' => (string)$t['car_id'],
            'car_name' => (string)($t['car_name'] ?? ''),
            'plate' => (string)($t['car_plate'] ?? ''),
            'status' => (string)$t['status'],
            'status_label' => self::STATUS_LABEL[$t['status']] ?? (string)$t['status'],
            'recorded_by' => (string)$t['created_by_name'],
            'odo_before' => (int)$t['odo_before'],
            'odo_after' => $t['odo_after'] !== null ? (int)$t['odo_after'] : null,
            'distance_km' => $t['distance_km'] !== null ? (int)$t['distance_km'] : null,
            'departed_at' => (string)$t['departed_at'],
            'returned_at' => $t['returned_at'],
            'closed_at' => $t['closed_at'],
            'note' => (string)$t['note'],
            'shift_code' => $t['shift_code'] ?? null,
            'shift_name' => (string)($t['shift_name'] ?? ''),
            'patients' => array_map(fn($p) => ['id' => (string)$p['id'], 'hn' => (string)$p['hn'], 'an' => (string)$p['an'], 'patient_name' => $p['patient_name'] ?? null, 'ward_id' => $p['ward_id'], 'ward' => (string)$p['ward_name']], $patients),
            'can_edit' => $mine && in_array($t['status'], Trip::OPEN, true),
        ];
    }

    private function detail(array $trip, array $user): array
    {
        $trip['car_name'] = '';
        $trip['car_plate'] = '';
        $car = $this->vehicles->find((string)$trip['car_id']);
        if ($car) {
            $trip['car_name'] = (string)$car['name'];
            $trip['car_plate'] = (string)($car['plate'] ?? '');
        }
        $patients = $this->patients->byTrip((string)$trip['id']);
        $out = $this->present($trip, $patients, $user);

        $equip = [];
        foreach ($this->equipment->byTrip((string)$trip['id']) as $e) {
            $equip[] = [
                'patient_id' => (string)$e['trip_patient_id'], 'item_id' => (string)$e['item_id'], 'name' => (string)$e['item_name'],
                'unit' => (string)$e['unit'], 'usage' => (string)$e['usage_kind'], 'qty_used' => (float)$e['qty_used'],
                'qty_before' => $e['qty_before'] !== null ? (float)$e['qty_before'] : null,
                'qty_after' => $e['qty_after'] !== null ? (float)$e['qty_after'] : null, 'note' => (string)$e['note'],
            ];
        }
        $out['equipment'] = $equip;

        // ฟอร์มตรวจอุปกรณ์ (รูปแบบเดียวกับหน้าเช็กปกติ): ยอดจากฐานข้อมูลตอนเรียก + สถานะที่บันทึกร่างไว้ของภารกิจนี้
        $out['form'] = [];
        if ($trip['status'] === Trip::RETURNED && $patients) {
            $payload = [];
            foreach ($this->equipment->byTrip((string)$trip['id']) as $e) {
                if ((string)$e['trip_patient_id'] !== (string)$patients[0]['id']) {
                    continue;
                }
                $st = json_decode((string)($e['line_state'] ?? ''), true);
                if (is_array($st)) {
                    $payload[] = $st;
                }
            }
            $out['form'] = $this->inspection->buildForm((string)$trip['car_id'], $payload ?: null, null);
        }
        return $out;
    }

    private static function requireDate(string $v, string $label): string
    {
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) || !VehicleStockService::validDate($v)) {
            throw new ApiException("{$label} ไม่ถูกต้อง", 422);
        }
        return $v;
    }

    /** เริ่มวัน (เวลาไทย) → รูปแบบเวลาเดียวกับคอลัมน์ (UTC ISO) สำหรับเปรียบเทียบสตริง */
    private static function dayStartUtc(string $ymd, int $plusDays = 0): string
    {
        $d = new \DateTime($ymd . ' 00:00:00', new \DateTimeZone('Asia/Bangkok'));
        if ($plusDays) {
            $d->modify("+{$plusDays} day");
        }
        $d->setTimezone(new \DateTimeZone('UTC'));
        return $d->format('Y-m-d\TH:i:s');
    }
}

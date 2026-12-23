<?php
declare(strict_types=1);

namespace App\Models;

/** ภารกิจการใช้รถ Refer (1 แถว = 1 Trip ID) */
class Trip extends Model
{
    public const IN_PROGRESS = 'IN_PROGRESS';
    public const RETURNED = 'RETURNED';
    public const COMPLETED = 'COMPLETED';
    public const CANCELLED = 'CANCELLED';
    /** ยังเปิดอยู่ (ยังไม่ปิด/ยกเลิก) */
    public const OPEN = [self::IN_PROGRESS, self::RETURNED];

    protected string $table = 'refer_trips';
    protected string $primaryKey = 'id';
    protected array $fillable = [
        'id', 'car_id', 'created_by_user_id', 'created_by_name', 'status', 'odo_before', 'odo_after', 'distance_km',
        'departed_at', 'returned_at', 'closed_at', 'note', 'shift_code', 'shift_name', 'create_token', 'created_at', 'updated_at',
    ];
    protected array $casts = ['odo_before' => 'int', 'odo_after' => 'int', 'distance_km' => 'int'];

    /** ล็อคแถว trip (ต้องอยู่ใน transaction ของผู้เรียก) */
    public function lockById(string $id): ?array
    {
        $stmt = $this->db->prepare("SELECT * FROM {$this->table} WHERE id = ? FOR UPDATE");
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        return $row ? $this->cast($row) : null;
    }

    public function findByToken(string $token): ?array
    {
        return $this->firstWhere('create_token', $token);
    }

    /** จำนวน trip ที่ยังเปิดอยู่ แยกตามรถและสถานะ: [car_id => ['IN_PROGRESS'=>n,'RETURNED'=>n]] */
    public function openCountsByCar(): array
    {
        $rows = $this->db->query(
            "SELECT car_id, status, COUNT(*) AS n FROM {$this->table} WHERE status IN ('IN_PROGRESS','RETURNED') GROUP BY car_id, status"
        )->fetchAll();
        $out = [];
        foreach ($rows as $r) {
            $out[(string)$r['car_id']][(string)$r['status']] = (int)$r['n'];
        }
        return $out;
    }
}

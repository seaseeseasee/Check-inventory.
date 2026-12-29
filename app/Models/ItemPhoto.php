<?php
declare(strict_types=1);

namespace App\Models;

/** รูปอุปกรณ์ประจำรถ (1 รูปต่อ 1 อุปกรณ์) */
class ItemPhoto extends Model
{
    protected string $table = 'refer_item_photos';
    protected string $primaryKey = 'item_id';
    protected array $fillable = ['item_id', 'mime', 'image', 'thumb', 'updated_at', 'updated_by'];

    /**
     * อุปกรณ์ของรถคันนี้ที่มีรูป: [item_id => เวอร์ชัน] (ไม่ดึงตัวรูป)
     * ยังไม่ได้รัน migration 022 = ไม่มีรูป — หน้าตรวจเช็กต้องใช้งานได้ตามปกติ
     */
    public function versions(string $carId): array
    {
        try {
            $stmt = $this->db->prepare(
                "SELECT p.item_id, p.updated_at FROM {$this->table} p JOIN refer_items i ON i.id = p.item_id WHERE i.car_id = ?"
            );
            $stmt->execute([$carId]);
        } catch (\PDOException $e) {
            if ($e->getCode() === '42S02') {
                return [];
            }
            throw $e;
        }
        $out = [];
        foreach ($stmt->fetchAll() as $row) {
            $out[(string)$row['item_id']] = self::version((string)$row['updated_at']);
        }
        return $out;
    }

    /** ใส่ photo_v ('' = ไม่มีรูป) ให้รายการอุปกรณ์ของรถคันเดียวกัน */
    public function attach(array $items, string $carId): array
    {
        $versions = $this->versions($carId);
        return array_map(fn($i) => $i + ['photo_v' => $versions[(string)$i['id']] ?? ''], $items);
    }

    /** @return array{mime:string,data:string}|null */
    public function read(string $itemId, bool $thumb): ?array
    {
        $column = $thumb ? 'thumb' : 'image';
        $stmt = $this->db->prepare("SELECT mime, {$column} AS data FROM {$this->table} WHERE item_id = ?");
        $stmt->execute([$itemId]);
        return $stmt->fetch() ?: null;
    }

    public function save(string $itemId, string $mime, string $image, string $thumb, string $at, string $by): string
    {
        $stmt = $this->db->prepare(
            "INSERT INTO {$this->table} (item_id, mime, image, thumb, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE mime = VALUES(mime), image = VALUES(image), thumb = VALUES(thumb),
                updated_at = VALUES(updated_at), updated_by = VALUES(updated_by)"
        );
        $stmt->execute([$itemId, $mime, $image, $thumb, $at, $by]);
        return self::version($at);
    }

    /**
     * คัดลอกรูปไปอุปกรณ์ที่สร้างใหม่ (รูปแยกกันคนละชุด — แก้/ลบของคันหนึ่งไม่กระทบอีกคัน)
     * ต้นทางไม่มีรูป หรือยังไม่ได้รัน migration 022 = ข้าม ไม่ทำให้การคัดลอกอุปกรณ์ล้มเหลว
     * @param array<string,string> $sources [รหัสอุปกรณ์ใหม่ => รหัสอุปกรณ์ต้นทาง]
     */
    public function copyMany(array $sources): void
    {
        if (!$sources) {
            return;
        }
        try {
            $stmt = $this->db->prepare(
                "INSERT INTO {$this->table} (item_id, mime, image, thumb, updated_at, updated_by)
                 SELECT ?, mime, image, thumb, updated_at, updated_by FROM {$this->table} WHERE item_id = ?"
            );
            foreach ($sources as $newId => $sourceId) {
                $stmt->execute([(string)$newId, $sourceId]);
            }
        } catch (\PDOException $e) {
            if ($e->getCode() !== '42S02') {
                throw $e;
            }
        }
    }

    /** ใช้ต่อท้าย URL ให้เบราว์เซอร์โหลดรูปใหม่เมื่อเปลี่ยนรูป */
    private static function version(string $updatedAt): string
    {
        return substr(md5($updatedAt), 0, 10);
    }
}

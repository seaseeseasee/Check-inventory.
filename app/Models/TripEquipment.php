<?php
declare(strict_types=1);

namespace App\Models;

class TripEquipment extends Model
{
    protected string $table = 'refer_trip_equipment';
    protected string $primaryKey = 'id';
    protected array $fillable = [
        'id', 'trip_id', 'trip_patient_id', 'item_id', 'item_name', 'unit', 'usage_kind',
        'qty_before', 'qty_used', 'qty_after', 'note', 'line_state', 'lot_used', 'updated_at',
    ];

    public function byTrip(string $tripId): array
    {
        $stmt = $this->db->prepare("SELECT * FROM {$this->table} WHERE trip_id = ? ORDER BY item_name, id");
        $stmt->execute([$tripId]);
        return $stmt->fetchAll();
    }

    public function deleteByPatient(string $tripPatientId): void
    {
        $this->db->prepare("DELETE FROM {$this->table} WHERE trip_patient_id = ?")->execute([$tripPatientId]);
    }
}

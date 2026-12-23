<?php
declare(strict_types=1);

namespace App\Models;

class TripPatient extends Model
{
    protected string $table = 'refer_trip_patients';
    protected string $primaryKey = 'id';
    protected array $fillable = ['id', 'trip_id', 'hn', 'an', 'patient_name', 'ward_id', 'ward_name', 'created_at'];

    public function byTrip(string $tripId): array
    {
        $stmt = $this->db->prepare("SELECT * FROM {$this->table} WHERE trip_id = ? ORDER BY created_at, id");
        $stmt->execute([$tripId]);
        return $stmt->fetchAll();
    }
}

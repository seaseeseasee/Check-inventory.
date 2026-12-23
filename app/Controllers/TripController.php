<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Middleware\RoleMiddleware;
use App\Services\TripService;

/** ใช้งานรถ Refer — ทุกเส้นทางต้องล็อกอิน (staff/admin); สิทธิ์รายภารกิจตรวจใน TripService */
class TripController extends Controller
{
    private TripService $service;
    private RoleMiddleware $role;

    public function __construct()
    {
        $this->service = new TripService();
        $this->role = new RoleMiddleware();
    }

    private function user(): array
    {
        $this->role->requireStaff();
        return $this->role->getCurrentUser() ?? [];
    }

    public function vehicles(): void
    {
        $this->user();
        $this->success(['vehicles' => $this->service->vehicles()]);
    }

    public function index(): void
    {
        $user = $this->user();
        $f = [];
        foreach (['status', 'car_id', 'an', 'hn', 'ward_id', 'from', 'to', 'user_id', 'limit', 'offset'] as $k) {
            if (isset($_GET[$k]) && is_string($_GET[$k])) {
                $f[$k] = $_GET[$k];
            }
        }
        $this->success(['trips' => $this->service->list($f, $user)]);
    }

    public function show(string $id): void
    {
        $this->success(['trip' => $this->service->get($id, $this->user())]);
    }

    public function store(): void
    {
        $user = $this->user();
        $res = $this->service->create($this->getInput(), $user);
        $this->success(['trip' => $res], !empty($res['duplicate']) ? 200 : 201);
    }

    public function returned(string $id): void
    {
        $user = $this->user();
        $this->success(['trip' => $this->service->recordReturn($id, $this->getInput(), $user)]);
    }

    public function equipment(string $id): void
    {
        $user = $this->user();
        $this->success(['trip' => $this->service->saveEquipment($id, $this->getInput(), $user)]);
    }

    public function close(string $id): void
    {
        $user = $this->user();
        $this->success(['trip' => $this->service->close($id, $user)]);
    }

    public function cancel(string $id): void
    {
        $user = $this->user();
        $this->success(['trip' => $this->service->cancel($id, $this->getInput(), $user)]);
    }

    public function report(string $id): void
    {
        $this->success(['report' => $this->service->report($id, $this->user())]);
    }
}

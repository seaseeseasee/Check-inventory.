// ========================================
// PAGE: ใช้งานรถ Refer (Trip)
//   นำรถออก (HN/AN/Ward + เลขไมล์) → รถกลับ (ไมล์) → ตรวจอุปกรณ์ที่ใช้รายผู้ป่วย → สรุป → ปิดภารกิจ+ตัดสต็อก
//   ยอดสต็อก/สถานะทุกอย่างคำนวณที่ server — หน้านี้ส่งแค่ข้อมูลที่ผู้ใช้กรอก
//   รายงาน (Scan View) เปิดเต็มจอบนมือถือ ไม่ต้องดาวน์โหลด/พิมพ์
// ========================================

window.tripApi = {
  vehicles: () => api.get('/trips/vehicles'),
  list: (params) => api.get('/trips' + (params ? '?' + params : '')),
  get: (id) => api.get(`/trips/${encodeURIComponent(id)}`),
  create: (data) => api.post('/trips', data),
  returned: (id, data) => api.post(`/trips/${encodeURIComponent(id)}/return`, data),
  saveEquipment: (id, data) => api.put(`/trips/${encodeURIComponent(id)}/equipment`, data),
  close: (id) => api.post(`/trips/${encodeURIComponent(id)}/close`, {}),
  cancel: (id, data) => api.post(`/trips/${encodeURIComponent(id)}/cancel`, data),
  report: (id) => api.get(`/trips/${encodeURIComponent(id)}/report`),
};

const TRIP_SHIFTS = [['morning', 'เวรเช้า'], ['afternoon', 'เวรบ่าย'], ['night', 'เวรดึก']];
function tripShiftLabel(code, name) {
  return (TRIP_SHIFTS.find(([c]) => c === code) || [])[1] || name || '';
}
function tripCurrentShift() {
  // ค่าเริ่มต้นของเวร (ผู้ใช้เปลี่ยนได้): ตามช่วงเวลาปัจจุบัน — ที่ server ตรวจซ้ำอีกครั้ง
  const h = new Date().getHours();
  return h >= 8 && h < 16 ? 'morning' : h >= 16 ? 'afternoon' : 'night';
}
const TRIP_STATUS_CLASS = { IN_PROGRESS: 'is-progress', RETURNED: 'is-await', COMPLETED: 'is-done', CANCELLED: 'is-cancel' };
const HN_AN_RE = /^\d{9}$/;

function tripFmtDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear() + 543} ${pad(d.getHours())}:${pad(d.getMinutes())} น.`;
}
function tripFmtQty(n) {
  const v = Number(n);
  return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '-';
}
function tripToken() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ========================================
// หน้า "ตรวจอุปกรณ์หลังรถกลับ" = สำเนา UI/ตรรกะของหน้า "เช็คของปกติ" (InspectionPage ขั้นที่ 3–4)
//   สืบทอดคลาสเดิมทั้งหมด (การ์ด/ล็อต/ชิ้น/เครื่อง/ตัวกรอง/ความคืบหน้า/ทุกรายการครบ/ล้างค่า/สรุป) — แก้เฉพาะ
//   ① DOM id: inspectionX → tripChkX (ไม่ชนกับหน้าเช็กปกติ)  ② ปลายทางบันทึก: ร่าง/ยืนยันผูก Trip ID (ไม่เรียก /staff/inspections)
//   ผลตรวจรอบเวรปกติจึงไม่ถูกแตะ; ยอดที่ใช้ตัดสต็อกที่ server ตอนปิดภารกิจเท่านั้น
// ========================================
class TripCheckPage extends InspectionPage {
  constructor(host, onClosed) {
    super();
    this.host = host;
    this.onClosed = onClosed;     // (trip) => void : ปิดการออกรีเฟอร์สำเร็จ
  }

  init() { /* ไม่ใช้ขั้นตอนเลือกรถ/ผู้ตรวจของหน้าเช็กปกติ */ }

  static mapId(id) { return String(id).replace(/^inspection/, 'tripChk'); }
  static mapSel(sel) { return String(sel).replace(/#inspection/g, '#tripChk'); }
  byId(id) { return document.getElementById(TripCheckPage.mapId(id)); }
  qs(sel) { return this.host.querySelector(TripCheckPage.mapSel(sel)) || document.querySelector(TripCheckPage.mapSel(sel)); }
  qsa(sel) { return this.host.querySelectorAll(TripCheckPage.mapSel(sel)); }

  /** HTML ของขั้นตรวจ + สรุป: สำเนาโครงเดียวกับหน้าเช็กปกติ (id ขึ้นต้น tripChk) */
  static markup() {
    return `
    <section class="wiz-step" id="tripChkStepCheck">
      <div class="chk-progress" aria-hidden="true">
        <div class="chk-progress-track"><i id="tripChkProgressBar"></i></div>
        <span id="tripChkProgressText"></span>
      </div>
      <div class="chk-head"><div class="top-info" id="tripChkLoginInfo"></div></div>
      <p class="wiz-sub" id="tripChkGroupSub" role="status" aria-live="polite"></p>
      <div class="chk-exp hidden" id="tripChkExpAlert" role="status"></div>
      <div class="chk-tools" id="tripChkTools">
        <input type="search" id="tripChkSearch" placeholder="ค้นหาชื่ออุปกรณ์" aria-label="ค้นหาชื่ออุปกรณ์ที่ตรวจ" autocomplete="off">
        <div class="chk-filter-row">
        <div class="chk-filters" role="group" aria-label="กรองตามสถานะการตรวจ">
          <button type="button" class="chip-btn on" data-chk-status="all" aria-pressed="true">ทั้งหมด <b data-chk-count="all"></b></button>
          <button type="button" class="chip-btn" data-chk-status="open" aria-pressed="false">ยังไม่ตรวจ <b data-chk-count="open"></b></button>
          <button type="button" class="chip-btn" data-chk-status="issue" aria-pressed="false">ต้องเติม / มีปัญหา <b data-chk-count="issue"></b></button>
        </div>
        <div class="chk-filters" role="group" aria-label="กรองตามประเภทอุปกรณ์">
          <button type="button" class="chip-btn on" data-chk-type="" aria-pressed="true">ทุกประเภท</button>
          <button type="button" class="chip-btn" data-chk-type="box" aria-pressed="false">กล่อง <b data-chk-tcount="box"></b></button>
          <button type="button" class="chip-btn" data-chk-type="individual" aria-pressed="false">รายชิ้น <b data-chk-tcount="individual"></b></button>
          <button type="button" class="chip-btn" data-chk-type="non_expiring" aria-pressed="false">เครื่อง / ถัง <b data-chk-tcount="non_expiring"></b></button>
        </div>
        </div>
        <div class="chk-actions">
          <span class="chk-actions-label">ตรวจสอบ:</span>
          <button type="button" class="chk-allok" id="tripChkCheckAllBtn" data-call="tripChkCheckAll">✓ ทุกรายการครบ</button>
          <button type="button" class="chk-clear" id="tripChkClearBtn" data-call="tripChkClear">ล้างค่าที่กรอก</button>
        </div>
        <small class="chk-actions-note">ใช้กับรายการที่แสดงอยู่ (ตามตัวกรอง)</small>
      </div>
      <p id="tripChkFilterEmpty" class="empty hidden" role="status">ไม่พบอุปกรณ์ตามที่ค้นหา/กรอง</p>
      <div class="chk-thead" aria-hidden="true">
        <span>รายการอุปกรณ์<br>วันหมดอายุ</span><span>บนรถ / มาตรฐาน</span><span>ใช้ / หายไป</span><span>หมายเหตุ</span>
      </div>
      <div id="tripChkItemTable" class="list chk-table"></div>
      <p class="autosave-note" id="tripChkAutosaveNote" role="status" aria-live="polite"></p>
      <div class="save-bar wiz-bar">
        <p id="tripChkSaveHint" class="save-hint"></p>
        <button type="button" id="tripChkNextBtn" class="chk-next" data-call="tripChkNext">💾 บันทึก และไปหน้าสรุป</button>
      </div>
    </section>
    <section class="wiz-step hidden" id="tripChkStepSummary">
      <h2>ตรวจสอบอีกครั้งก่อนยืนยัน</h2>
      <div class="top-info" id="tripChkSummaryInfo"></div>
      <div id="tripChkSummary"></div>
      <p class="trip-warn">เมื่อยืนยัน ระบบจะตัดสต็อกตามรายการที่ใช้ไป และปิดการออกรีเฟอร์ (แก้ไขภายหลังไม่ได้)</p>
      <div class="save-bar wiz-bar is-static wiz-submit-bar">
        <button type="button" class="small-btn gray" data-call="tripChkBackToCheck">‹ กลับไปแก้ไข</button>
        <button id="tripChkSubmitBtn" type="button" class="wiz-submit" data-call="tripChkSubmit">ยืนยันการใช้อุปกรณ์และปิดการออกรีเฟอร์</button>
      </div>
    </section>`;
  }

  /** เริ่มหน้าตรวจจากฟอร์มที่ server ส่งมา (ร่างของภารกิจนี้ถูกใส่ในฟอร์มแล้ว) */
  open(trip) {
    this.trip = trip;
    const form = (trip.form || []).map((f) => ({ ...f, trip_used: 0 }));   // ป้าย "ตัดแล้วจากรถ Refer" ของหน้าเช็กปกติไม่เกี่ยวกับหน้านี้
    this.session = { mode: 'trip', id: trip.id, car_id: trip.car_id, results: form, revision: 0 };
    this.items = form.map((item) => this.initItemState(item));
    this.order = this.buildOrder();
    this.resetFilter();
    const pt = trip.patients[0] || {};
    const info = `<span class="info-pill is-plate">${UI.escape(trip.plate || trip.car_name || '')}</span>
      <span class="info-pill is-nurse">AN ${UI.escape(pt.an || '')}</span>
      <span class="info-pill is-date">${UI.escape(pt.ward || '')}</span>
      <span class="info-pill is-shift shift-badge">${UI.escape(tripShiftLabel(trip.shift_code, trip.shift_name))}</span>`;
    ['inspectionLoginInfo', 'inspectionSummaryInfo'].forEach((id) => { const el = this.byId(id); if (el) el.innerHTML = info; });
    this.bindTripEvents();
    if (this.items.length) this.showCheck();
    else { window.toast.info('รถคันนี้ไม่มีรายการอุปกรณ์ให้ตรวจ — ไปหน้าสรุปเพื่อปิดการออกรีเฟอร์ได้เลย'); this.showSummary(); }
  }

  bindTripEvents() {
    const table = this.byId('inspectionItemTable');
    table?.addEventListener('input', (e) => this.onFieldInput(e));
    table?.addEventListener('click', (e) => this.onCardClick(e));
    this.byId('inspectionSummary')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-goto]');
      if (btn) this.editItem(Number(btn.dataset.goto));
    });
    const search = this.byId('inspectionSearch');
    search?.addEventListener('input', UI.debounce(() => { this.filter.q = search.value.trim().toLowerCase(); this.applyFilter(); }, 150));
    this.byId('inspectionTools')?.addEventListener('click', (e) => {
      const status = e.target.closest('[data-chk-status]');
      const type = e.target.closest('[data-chk-type]');
      if (status) this.filter.status = status.dataset.chkStatus;
      else if (type) this.filter.type = type.dataset.chkType;
      else return;
      this.applyFilter();
    });
  }

  goStep(step) {
    this.step = step;
    this.byId('inspectionStepCheck')?.classList.toggle('hidden', step !== 'check');
    this.byId('inspectionStepSummary')?.classList.toggle('hidden', step !== 'summary');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  backToCheck() { this.showCheck(); }

  /** บันทึกผลตรวจล่าสุดลง Trip (ไม่ตัดสต็อก) — ไม่สำเร็จจะ throw ให้ผู้เรียกจัดการ */
  saveResults() {
    return window.tripApi.saveEquipment(this.trip.id, { patient_id: this.trip.patients[0].id, results: this.payloadLines() });
  }

  /** ปุ่ม "บันทึก และไปหน้าสรุป": ตรวจครบ → บันทึกสำเร็จ → จึงไปหน้าสรุป (บันทึกไม่สำเร็จ = อยู่หน้าเดิม) */
  async next() {
    if (!this.session || this.saving || !this.ensureAllChecked()) return;
    this.saving = true;   // กันกดซ้ำระหว่างบันทึก
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    const btn = this.byId('inspectionNextBtn');
    UI.setLoading(btn, true);
    try {
      await this.saveResults();
      if (!this.host.isConnected) return;   // ผู้ใช้ออกจากหน้านี้ไปแล้วระหว่างบันทึก
      window.toast.success('บันทึกผลการตรวจแล้ว');
      this.showSummary();
    } catch (error) {
      window.toast.error('บันทึกไม่สำเร็จ ข้อมูลที่กรอกไว้ยังอยู่ครบ ลองกดอีกครั้งได้ — ' + error.message, 9000);
      this.scheduleDraft();   // ยกเลิกร่างอัตโนมัติไปแล้วก่อนบันทึก จึงตั้งใหม่
    } finally {
      this.saving = false;
      UI.setLoading(btn, false);
    }
  }

  /** ร่างอัตโนมัติ: บันทึกผูก Trip ID/AN — ไม่ตัดสต็อก ไม่แตะรอบตรวจปกติ */
  async saveDraft() {
    if (!this.session || this.session.mode !== 'trip') return;
    const note = this.byId('inspectionAutosaveNote');
    try {
      await this.saveResults();
      if (note) note.textContent = 'บันทึกร่างอัตโนมัติแล้ว ' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    } catch (error) {
      if (note) note.textContent = 'บันทึกร่างไม่สำเร็จ: ' + error.message;
    }
  }

  async flushDraft() {
    if (!this.session) return;
    if (this.draftTimer) { clearTimeout(this.draftTimer); this.draftTimer = null; await this.saveDraft(); }
  }

  /** ยืนยัน: บันทึกผลตรวจล่าสุด แล้วปิดภารกิจ+ตัดสต็อก (ทำที่ server ในธุรกรรมเดียว) */
  async submitInspection() {
    if (!this.session || this.submitting) return;
    const open = this.items.map((item, index) => ({ item, index, ev: this.evaluate(item) })).filter(({ ev }) => this.isOpen(ev.result));
    if (open.length) {
      window.toast.warning(`ยังตรวจไม่ครบ ${open.length} รายการ — ${open[0].item.name}: ${open[0].ev.text}`);
      this.editItem(open[0].index);
      return;
    }
    const an = this.trip.patients[0].an;
    const ok = await window.confirmDialog(`ยืนยันการใช้อุปกรณ์และปิดการออกรีเฟอร์ AN ${an}?\nระบบจะตัดสต็อกตามรายการที่ใช้ไปทันที`, { confirmText: 'ยืนยันและตัดสต็อก', tone: 'ok' });
    if (!ok) return;
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    this.submitting = true;
    const btn = this.byId('inspectionSubmitBtn');
    UI.setLoading(btn, true);
    try {
      await this.saveResults();
      const res = await window.tripApi.close(this.trip.id);
      window.toast.success(res.data.trip.already_closed ? 'การออกรีเฟอร์ครั้งนี้ปิดไปแล้ว (ไม่ตัดสต็อกซ้ำ)' : 'ปิดการออกรีเฟอร์และตัดสต็อกแล้ว');
      this.session = null;
      this.onClosed?.(res.data.trip);
    } catch (error) {
      const list = error.data && Array.isArray(error.data.errors) ? '\n• ' + error.data.errors.slice(0, 5).join('\n• ') : '';
      window.toast.error('ปิดการออกรีเฟอร์ไม่สำเร็จ ข้อมูลที่กรอกไว้ยังอยู่ครบ ลองกดอีกครั้งได้ — ' + error.message + list, 9000);
    } finally {
      this.submitting = false;
      UI.setLoading(btn, false);
    }
  }
}
window.tripChkCheckAll = () => window.tripsPage?.chk?.checkAll();
window.tripChkClear = () => window.tripsPage?.chk?.clearEntries();
window.tripChkNext = () => window.tripsPage?.chk?.next();
window.tripChkBackToCheck = () => window.tripsPage?.chk?.backToCheck();
window.tripChkSubmit = () => window.tripsPage?.chk?.submitInspection();

class TripsPage {
  constructor() {
    this.root = document.getElementById('tripsRoot');
    this.view = 'home';          // home | new | detail
    this.vehicles = [];
    this.wards = [];
    this.trips = [];
    this.filters = { status: 'open', an: '', hn: '', car_id: '', ward_id: '', from: '', to: '' };
    this.form = null;            // ฟอร์มนำรถออก (มี client_token ค้างไว้จนกว่าจะสำเร็จ)
    this.trip = null;            // รายละเอียดการออกรีเฟอร์ที่เปิดอยู่
    this.chk = null;             // TripCheckPage ของการออกรีเฟอร์ที่เปิดอยู่ (เฉพาะ RETURNED)
    this.busy = false;
    this.reportFont = 1;
    if (!this.root) return;
    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('input', (e) => this.onInput(e));
    this.root.addEventListener('change', (e) => this.onInput(e));
    document.getElementById('tripReport')?.addEventListener('click', (e) => this.onReportClick(e));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closeReport(); });
    this.loadHome();
  }

  isAdmin() { return window.auth?.getUser?.()?.role === 'admin'; }

  // ---------- โหลดข้อมูล ----------
  async loadHome() {
    this.view = 'home';
    this.root.innerHTML = '<p class="trip-note" role="status">กำลังโหลด…</p>';
    try {
      const [v, w] = await Promise.all([window.tripApi.vehicles(), this.wards.length ? Promise.resolve(null) : window.departmentApi.getAll()]);
      this.vehicles = v.data?.vehicles || [];
      if (w) this.wards = (w.data || []).filter((d) => d.active !== false && d.active !== 0);
      await this.loadList(false);
      this.render();
    } catch (error) {
      this.root.innerHTML = `<p class="trip-error" role="alert">โหลดข้อมูลไม่สำเร็จ: ${UI.escape(error.message)} <button type="button" class="small-btn gray" data-action="reload">ลองใหม่</button></p>`;
    }
  }

  async loadList(render = true) {
    const p = new URLSearchParams();
    Object.entries(this.filters).forEach(([k, val]) => { if (val) p.set(k, val); });
    const res = await window.tripApi.list(p.toString());
    this.trips = res.data?.trips || [];
    if (render) this.renderList();
  }

  async openTrip(id, step) {
    this.setBusy(true);
    try {
      const res = await window.tripApi.get(id);
      this.setTrip(res.data.trip, step);
    } catch (error) {
      window.toast.error(error.message);
    } finally {
      this.setBusy(false);
    }
  }

  setTrip(trip) {
    this.trip = trip;
    this.view = 'detail';
    this.chk = null;
    this.render();
    window.scrollTo({ top: 0 });
    if (trip.status === 'IN_PROGRESS' && trip.can_edit) this.showReminder();
  }

  setBusy(b) {
    this.busy = b;
    this.root.classList.toggle('is-busy', b);
    this.root.querySelectorAll('button').forEach((btn) => { if (btn.dataset.keepEnabled !== '1') btn.disabled = b || btn.dataset.disabled === '1'; });
  }

  // ---------- วาดหน้า ----------
  render() {
    if (this.view === 'new') return this.renderNew();
    if (this.view === 'detail') return this.renderDetail();
    this.root.innerHTML = `
      <div class="card trip-card">
        <h2>ใช้งานรถ Refer</h2>
        <p class="trip-note">เลือกรถเพื่อบันทึกการนำรถออกไปรับ-ส่งผู้ป่วย รถ 1 คันออกรีเฟอร์ได้หลายครั้งพร้อมกัน (แยกตามผู้ป่วย/AN)</p>
        <div class="trip-cars">${this.vehicles.map((c) => this.carCard(c)).join('') || '<p class="trip-note">ไม่พบรถ Refer ในระบบ</p>'}</div>
      </div>
      <div class="card trip-card">
        <h2>รายการการออกรีเฟอร์</h2>
        ${this.filterBar()}
        <p class="trip-count" id="tripCount" role="status"></p>
        <div id="tripList" class="trip-list"></div>
      </div>`;
    this.renderList();
  }

  carCard(c) {
    const stateClass = { available: 'is-ok', in_use: 'is-progress', awaiting_check: 'is-await', unavailable: 'is-cancel' }[c.state] || '';
    const extra = [c.in_progress ? `กำลังออกรีเฟอร์ ${c.in_progress} ครั้ง` : '', c.awaiting_check ? `รอตรวจอุปกรณ์ ${c.awaiting_check} ครั้ง` : ''].filter(Boolean).join(' · ');
    return `<div class="trip-car">
      <div class="trip-car-head"><strong>${UI.escape(c.plate || c.name)}</strong><span class="trip-badge ${stateClass}">${UI.escape(c.state_label)}</span></div>
      <div class="trip-car-sub">${UI.escape(c.name)}${c.brand_model ? ' · ' + UI.escape(c.brand_model) : ''}</div>
      ${extra ? `<div class="trip-car-sub">${UI.escape(extra)}</div>` : ''}
      <button type="button" class="trip-big" data-action="new-trip" data-car="${UI.escape(c.id)}" ${c.usable ? '' : 'disabled data-disabled="1"'}>${c.usable ? 'นำรถออก Refer' : 'รถงดใช้งาน'}</button>
    </div>`;
  }

  filterBar() {
    const f = this.filters;
    const chips = [['open', 'ที่ยังไม่ปิด'], ['IN_PROGRESS', 'กำลังใช้งาน'], ['RETURNED', 'รอตรวจอุปกรณ์'], ['COMPLETED', 'ปิดงานแล้ว'], ['CANCELLED', 'ยกเลิก'], ['', 'ทั้งหมด']];
    return `<div class="trip-filter">
      <div class="trip-chips" role="group" aria-label="กรองสถานะ">${chips.map(([v, l]) => `<button type="button" class="chip-btn ${f.status === v ? 'on' : ''}" data-action="filter-status" data-value="${v}">${l}</button>`).join('')}</div>
      <div class="trip-filter-grid">
        <label>AN<input type="text" inputmode="numeric" maxlength="9" data-filter="an" value="${UI.escape(f.an)}" placeholder="เช่น 123456789"></label>
        <label>HN<input type="text" inputmode="numeric" maxlength="9" data-filter="hn" value="${UI.escape(f.hn)}"></label>
        <label>Ward<select data-filter="ward_id"><option value="">ทุก Ward</option>${this.wards.map((w) => `<option value="${UI.escape(w.id)}" ${f.ward_id === w.id ? 'selected' : ''}>${UI.escape(w.name)}</option>`).join('')}</select></label>
        <label>ทะเบียนรถ<select data-filter="car_id"><option value="">ทุกคัน</option>${this.vehicles.map((c) => `<option value="${UI.escape(c.id)}" ${f.car_id === c.id ? 'selected' : ''}>${UI.escape(c.plate || c.name)}</option>`).join('')}</select></label>
        <label>ตั้งแต่วันที่<input type="date" data-filter="from" value="${UI.escape(f.from)}"></label>
        <label>ถึงวันที่<input type="date" data-filter="to" value="${UI.escape(f.to)}"></label>
      </div>
    </div>`;
  }

  renderList() {
    const box = document.getElementById('tripList');
    if (!box) return;
    document.getElementById('tripCount').textContent = `พบการออกรีเฟอร์ ${this.trips.length} ครั้ง${this.isAdmin() ? '' : ' (เฉพาะของคุณ)'}`;
    box.innerHTML = this.trips.map((t) => {
      const pt = t.patients[0] || {};
      const action = t.status === 'IN_PROGRESS' ? 'บันทึกรถกลับ' : t.status === 'RETURNED' ? 'ตรวจอุปกรณ์' : t.status === 'COMPLETED' ? 'ดูรายงาน' : 'ดูรายละเอียด';
      return `<button type="button" class="trip-item" data-action="open-trip" data-id="${UI.escape(t.id)}">
        <span class="trip-item-an">AN ${UI.escape(pt.an || '-')}</span>
        <span class="trip-badge ${TRIP_STATUS_CLASS[t.status] || ''}">${UI.escape(t.status_label)}</span>
        <span class="trip-item-meta">HN ${UI.escape(pt.hn || '-')} · ${UI.escape(pt.ward || '-')}</span>
        <span class="trip-item-meta">${UI.escape(t.plate || t.car_name)} · ${UI.escape(tripFmtDateTime(t.departed_at))} · ${UI.escape(t.recorded_by)}</span>
        <span class="trip-item-go">${action} ›</span>
      </button>`;
    }).join('') || '<p class="trip-note">ไม่พบการออกรีเฟอร์ตามเงื่อนไข</p>';
  }

  // ---------- ฟอร์มนำรถออก ----------
  startNew(carId) {
    const car = this.vehicles.find((c) => c.id === carId);
    if (!car) return;
    this.form = { car, token: tripToken(), odo: car.last_odometer != null ? '' : '', hn: '', an: '', ward_id: '', patient_name: '', shift_code: tripCurrentShift(), note: '' };
    this.view = 'new';
    this.render();
    window.scrollTo({ top: 0 });
  }

  renderNew() {
    const f = this.form;
    this.root.innerHTML = `<div class="card trip-card">
      <button type="button" class="small-btn gray" data-action="back">‹ กลับ</button>
      <h2>นำรถออก Refer</h2>
      <div class="trip-summary"><strong>${UI.escape(f.car.plate || f.car.name)}</strong> · ${UI.escape(f.car.name)}</div>
      <p class="trip-note">วันที่/เวลาออกเดินทางและผู้บันทึก ระบบบันทึกให้อัตโนมัติ</p>
      <div class="trip-form">
        <label>เลขไมล์ก่อนออกเดินทาง (กม.) *
          <input type="text" inputmode="numeric" maxlength="7" data-form="odo" value="${UI.escape(f.odo)}" autocomplete="off">
          ${f.car.last_odometer != null ? `<small>ไมล์ล่าสุดที่ระบบมี: ${UI.escape(String(f.car.last_odometer))}</small>` : ''}
        </label>
        <label>HN (ตัวเลข 9 หลัก) *<input type="text" inputmode="numeric" maxlength="9" data-form="hn" value="${UI.escape(f.hn)}" autocomplete="off"></label>
        <label>AN (ตัวเลข 9 หลัก) *<input type="text" inputmode="numeric" maxlength="9" data-form="an" value="${UI.escape(f.an)}" autocomplete="off"></label>
        <label>เวร *<select data-form="shift_code">${TRIP_SHIFTS.map(([c, l]) => `<option value="${c}" ${f.shift_code === c ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>ชื่อ-นามสกุลผู้ป่วย (ถ้ามี)<input type="text" maxlength="255" data-form="patient_name" value="${UI.escape(f.patient_name)}" autocomplete="off"></label>
        <label>Ward *<select data-form="ward_id"><option value="">เลือก Ward</option>${this.wards.map((w) => `<option value="${UI.escape(w.id)}" ${f.ward_id === w.id ? 'selected' : ''}>${UI.escape(w.name)}</option>`).join('')}</select></label>
        <label>หมายเหตุ (ถ้ามี)<input type="text" maxlength="200" data-form="note" value="${UI.escape(f.note)}"></label>
      </div>
      <p class="trip-error" id="tripFormError" role="alert"></p>
      <button type="button" class="trip-big" data-action="submit-new">ยืนยันนำรถออก Refer</button>
    </div>`;
  }

  async submitNew() {
    const f = this.form;
    const err = [];
    if (!/^\d{1,7}$/.test(f.odo)) err.push('เลขไมล์ต้องเป็นตัวเลข');
    if (!HN_AN_RE.test(f.hn)) err.push('HN ต้องเป็นตัวเลข 9 หลัก');
    if (!HN_AN_RE.test(f.an)) err.push('AN ต้องเป็นตัวเลข 9 หลัก');
    if (!f.ward_id) err.push('กรุณาเลือก Ward');
    const box = document.getElementById('tripFormError');
    if (err.length) { box.textContent = err.join(' · '); return; }
    box.textContent = '';
    const ward = this.wards.find((w) => w.id === f.ward_id);
    const ok = await window.confirmDialog(`นำรถออก Refer?\n${f.car.plate || f.car.name}\nAN ${f.an} · HN ${f.hn} · ${ward?.name || ''}\n${tripShiftLabel(f.shift_code)}${f.patient_name.trim() ? ' · ' + f.patient_name.trim() : ''}\nเลขไมล์ ${f.odo}`, { confirmText: 'ยืนยันนำรถออก', tone: 'ok' });
    if (!ok) return;
    this.setBusy(true);
    try {
      const res = await window.tripApi.create({ client_token: f.token, car_id: f.car.id, odo_before: f.odo, shift_code: f.shift_code, patient: { hn: f.hn, an: f.an, ward_id: f.ward_id, patient_name: f.patient_name.trim() }, note: f.note });
      window.toast.success(res.data.trip.duplicate ? 'การออกรีเฟอร์ครั้งนี้ถูกบันทึกไว้แล้ว' : 'บันทึกการนำรถออกแล้ว');
      this.form = null;
      this.setTrip(res.data.trip);
    } catch (error) {
      box.textContent = error.message;
      window.toast.error(error.message);
    } finally {
      this.setBusy(false);
    }
  }

  // ---------- รายละเอียดภารกิจ ----------
  tripHeader(t) {
    const pt = t.patients[0] || {};
    const shift = tripShiftLabel(t.shift_code, t.shift_name);
    return `<button type="button" class="small-btn gray" data-action="back">‹ รายการการออกรีเฟอร์</button>
      <h2 class="trip-title">บันทึกนำส่ง</h2>
      <div class="trip-an-head"><span class="trip-an-label">AN</span><span class="trip-an-big">${UI.escape(pt.an || '-')}</span><span class="trip-badge ${TRIP_STATUS_CLASS[t.status] || ''}">${UI.escape(t.status_label)}</span></div>
      <dl class="trip-dl">
        <div><dt>HN</dt><dd>${UI.escape(pt.hn || '-')}</dd></div>
        ${pt.patient_name ? `<div><dt>ชื่อ-นามสกุลผู้ป่วย</dt><dd>${UI.escape(pt.patient_name)}</dd></div>` : ''}
        <div><dt>เวร</dt><dd>${UI.escape(shift || '-')}</dd></div>
        <div><dt>Ward</dt><dd>${UI.escape(pt.ward || '-')}</dd></div>
        <div><dt>ทะเบียนรถ</dt><dd>${UI.escape(t.plate || t.car_name)}</dd></div>
        <div><dt>ผู้บันทึก</dt><dd>${UI.escape(t.recorded_by)}</dd></div>
        <div><dt>ออกเดินทาง</dt><dd>${UI.escape(tripFmtDateTime(t.departed_at))}</dd></div>
        <div><dt>ไมล์ก่อนออก</dt><dd>${UI.escape(String(t.odo_before))}</dd></div>
        ${t.returned_at ? `<div><dt>รถกลับ</dt><dd>${UI.escape(tripFmtDateTime(t.returned_at))}</dd></div>` : ''}
        ${t.odo_after != null ? `<div><dt>ไมล์เมื่อกลับ</dt><dd>${UI.escape(String(t.odo_after))} (ระยะทาง ${UI.escape(String(t.distance_km))} กม.)</dd></div>` : ''}
      </dl>
      ${t.note ? `<p class="trip-note">หมายเหตุ: ${UI.escape(t.note)}</p>` : ''}`;
  }

  renderDetail() {
    const t = this.trip;
    let body = '';
    if (t.status === 'IN_PROGRESS') body = this.returnForm(t);
    else if (t.status === 'RETURNED') body = this.equipmentView(t);
    else if (t.status === 'COMPLETED') body = this.completedView(t);
    else body = '<p class="trip-note">การออกรีเฟอร์ครั้งนี้ถูกยกเลิก ไม่มีการตัดสต็อก</p>';
    const canCancel = t.can_edit;
    this.root.innerHTML = `<div class="card trip-card">${this.tripHeader(t)}${body}
      ${canCancel ? '<button type="button" class="small-btn gray trip-cancel" data-action="cancel-trip">ยกเลิกการออกรีเฟอร์ครั้งนี้</button>' : ''}
    </div>`;
    if (t.status === 'RETURNED' && t.can_edit) this.mountCheck(t);
  }

  /** ใส่หน้าตรวจอุปกรณ์ (สำเนาหน้าเช็กปกติ) ลงในรายละเอียดภารกิจ */
  mountCheck(t) {
    const host = document.getElementById('tripChkHost');
    if (!host) return;
    host.innerHTML = TripCheckPage.markup();
    this.chk = new TripCheckPage(host, (trip) => { this.setTrip(trip); this.openReport(); });
    window.tripsPage = this;
    this.chk.open(t);
  }

  returnForm(t) {
    if (!t.can_edit) return '<p class="trip-note">รอผู้บันทึกการออกรีเฟอร์บันทึกรถกลับ</p>';
    return `<h3>เมื่อรถกลับถึงโรงพยาบาล</h3>
      <p class="trip-note">เวลารถกลับระบบบันทึกให้อัตโนมัติ</p>
      <div class="trip-form">
        <label>เลขไมล์เมื่อรถกลับ (กม.) *<input type="text" inputmode="numeric" maxlength="7" data-ret="odo_after" autocomplete="off"></label>
        <label>หมายเหตุเพิ่มเติม (ถ้ามี)<input type="text" maxlength="200" data-ret="note" value="${UI.escape(t.note || '')}"></label>
      </div>
      <p class="trip-error" id="tripRetError" role="alert"></p>
      <button type="button" class="trip-big" data-action="submit-return">บันทึกรถกลับ และไปตรวจอุปกรณ์</button>`;
  }

  async submitReturn() {
    const odo = this.root.querySelector('[data-ret="odo_after"]').value.trim();
    const note = this.root.querySelector('[data-ret="note"]').value;
    const box = document.getElementById('tripRetError');
    if (!/^\d{1,7}$/.test(odo)) { box.textContent = 'เลขไมล์ต้องเป็นตัวเลข'; return; }
    if (Number(odo) < this.trip.odo_before) { box.textContent = `เลขไมล์เมื่อกลับต้องไม่ต่ำกว่าเลขไมล์ก่อนออก (${this.trip.odo_before})`; return; }
    box.textContent = '';
    this.setBusy(true);
    try {
      const res = await window.tripApi.returned(this.trip.id, { odo_after: odo, note });
      window.toast.success(`บันทึกรถกลับแล้ว ระยะทาง ${res.data.trip.distance_km} กม.`);
      this.setTrip(res.data.trip, 'check');
    } catch (error) {
      box.textContent = error.message;
      window.toast.error(error.message);
    } finally {
      this.setBusy(false);
    }
  }

  // ---------- ตรวจอุปกรณ์ (ใช้หน้าตรวจแบบเดียวกับเช็คของปกติ — ดู TripCheckPage) ----------
  equipmentView(t) {
    if (!t.can_edit) return '<p class="trip-note">รอผู้บันทึกการออกรีเฟอร์ตรวจอุปกรณ์</p>';
    return `<h3>ตรวจอุปกรณ์หลังรถกลับ — AN ${UI.escape(t.patients[0].an)}</h3>
      <p class="trip-note">กรอกจำนวนที่ใช้ไป/หายไปของผู้ป่วยรายนี้ ระบบบันทึกร่างให้อัตโนมัติ และยังไม่ตัดสต็อกจนกว่าจะยืนยันปิดการออกรีเฟอร์ ผลตรวจนี้แยกจากการเช็คของปกติรอบเวร</p>
      <div id="tripChkHost"></div>`;
  }

  completedView(t) {
    const used = (t.equipment || []).filter((e) => e.usage !== 'not_used');
    return `<h3>เสร็จสิ้นการออกรีเฟอร์</h3>
      <p class="trip-note">ปิดการออกรีเฟอร์เมื่อ ${UI.escape(tripFmtDateTime(t.closed_at))} · ใช้อุปกรณ์ ${used.length} รายการ</p>
      <button type="button" class="trip-big" data-action="open-report">เปิดรายงานสำหรับสแกน</button>`;
  }

  async cancelTrip() {
    const reason = window.prompt('เหตุผลที่ยกเลิกการออกรีเฟอร์ (ไม่ตัดสต็อก)');
    if (!reason || !reason.trim()) return;
    this.setBusy(true);
    try {
      const res = await window.tripApi.cancel(this.trip.id, { reason: reason.trim() });
      window.toast.success('ยกเลิกการออกรีเฟอร์แล้ว');
      this.setTrip(res.data.trip);
    } catch (error) {
      window.toast.error(error.message);
    } finally {
      this.setBusy(false);
    }
  }

  // ---------- รายงาน (Scan View) ----------
  async openReport() {
    const host = document.getElementById('tripReport');
    if (!host || !this.trip) return;
    try {
      const res = await window.tripApi.report(this.trip.id);
      this.reportData = res.data.report;
      this.renderReport();
      host.classList.remove('hidden');
      document.body.classList.add('trip-report-open');
      host.querySelector('[data-report-action="close"]')?.focus();
    } catch (error) {
      window.toast.error(error.message);
    }
  }

  renderReport() {
    const r = this.reportData;
    const host = document.getElementById('tripReport');
    const p = r.patients[0] || { used: [] };
    const usedRows = (p.used || []).filter((u) => Number(u.qty_used) > 0);
    host.style.setProperty('--trip-scale', String(this.reportFont));
    host.innerHTML = `<div class="trip-report-bar">
        <button type="button" data-report-action="smaller" aria-label="ลดขนาดตัวอักษร">A−</button>
        <button type="button" data-report-action="bigger" aria-label="เพิ่มขนาดตัวอักษร">A+</button>
        <button type="button" data-report-action="fullscreen">เต็มจอ</button>
        <button type="button" data-report-action="close">ปิด</button>
      </div>
      <div class="trip-report-body">
        <div class="trip-report-org">${UI.escape(r.org_name || 'โรงพยาบาล')}</div>
        <div class="trip-report-title">${UI.escape(r.title)}</div>
        <div class="trip-report-ids">
          <div class="trip-report-id"><span>AN</span><b>${UI.escape(p.an)}</b></div>
          <div class="trip-report-id"><span>HN</span><b>${UI.escape(p.hn)}</b></div>
        </div>
        ${p.patient_name ? `<div class="trip-report-row"><span>ชื่อผู้ป่วย</span><b>${UI.escape(p.patient_name)}</b></div>` : ''}
        ${r.shift_code || r.shift_name ? `<div class="trip-report-row"><span>เวร</span><b>${UI.escape(tripShiftLabel(r.shift_code, r.shift_name))}</b></div>` : ''}
        <div class="trip-report-row"><span>Ward</span><b>${UI.escape(p.ward)}</b></div>
        <div class="trip-report-row"><span>ทะเบียนรถ</span><b>${UI.escape(r.car.plate || r.car.name)}</b></div>
        <div class="trip-report-row"><span>ออกเดินทาง</span><b>${UI.escape(tripFmtDateTime(r.departed_at))}</b></div>
        <div class="trip-report-row"><span>รถกลับ</span><b>${UI.escape(tripFmtDateTime(r.returned_at))}</b></div>
        <div class="trip-report-row"><span>เลขไมล์</span><b>${UI.escape(String(r.odo_before))} → ${UI.escape(String(r.odo_after ?? '-'))} (${UI.escape(String(r.distance_km ?? '-'))} กม.)</b></div>
        <div class="trip-report-row"><span>ผู้บันทึก</span><b>${UI.escape(r.recorded_by)}</b></div>
        <div class="trip-report-h">อุปกรณ์ที่ใช้</div>
        ${usedRows.length ? usedRows.map((u) => `<div class="trip-report-item"><span class="n">${UI.escape(u.name)}</span><span class="q">${tripFmtQty(u.qty_used)} ${UI.escape(u.unit || '')}</span>${u.note ? `<span class="m">${UI.escape(u.note)}</span>` : ''}</div>`).join('') : '<div class="trip-report-none">ไม่มีการใช้อุปกรณ์</div>'}
        <div class="trip-report-foot">Trip ${UI.escape(r.trip_id)} · ปิดการออกรีเฟอร์ ${UI.escape(tripFmtDateTime(r.closed_at))}</div>
      </div>`;
  }

  onReportClick(e) {
    const btn = e.target.closest('[data-report-action]');
    if (!btn) return;
    const a = btn.dataset.reportAction;
    if (a === 'close') this.closeReport();
    else if (a === 'bigger') { this.reportFont = Math.min(2, +(this.reportFont + 0.15).toFixed(2)); this.renderReport(); }
    else if (a === 'smaller') { this.reportFont = Math.max(0.8, +(this.reportFont - 0.15).toFixed(2)); this.renderReport(); }
    else if (a === 'fullscreen') {
      const host = document.getElementById('tripReport');
      if (document.fullscreenElement) document.exitFullscreen?.();
      else host.requestFullscreen?.().catch(() => window.toast.warning('เบราว์เซอร์นี้ไม่รองรับโหมดเต็มจอ'));
    }
  }

  closeReport() {
    const host = document.getElementById('tripReport');
    if (!host || host.classList.contains('hidden')) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    host.classList.add('hidden');
    document.body.classList.remove('trip-report-open');
  }

  // ---------- Popup เตือนรายการค้างบันทึก ----------
  /** แสดงทุกครั้งที่เปิดหน้าบันทึกนำส่งของรถที่ยังไม่กลับ — ช่องติ๊กเป็นรายการเตือนความจำ ไม่บันทึกลงระบบ และไม่แตะข้อมูล Trip/ร่างผลตรวจ */
  showReminder() {
    if (this.reminder) return;
    const modal = new Modal({
      title: 'รีเฟอร์ครั้งนี้ ค้างบันทึก',
      content: `
        <label class="trip-remind-item"><input type="checkbox"><span>เลขไมล์ หลังกลับ</span></label>
        <label class="trip-remind-item"><input type="checkbox"><span>เช็ครถซ้ำ หลังกลับ</span></label>`,
      size: 'sm',
      onClose: () => { this.reminder = null; },
    }).render();
    this.reminder = modal;
    modal.element.classList.add('trip-remind');
    const actions = modal.element.querySelector('.sheet-actions');
    actions.innerHTML = '<button type="button" data-action="ok">รับทราบ</button>';
    actions.querySelector('[data-action="ok"]').onclick = () => modal.destroy();
    modal.open();
  }

  // ---------- เหตุการณ์ ----------
  onInput(e) {
    const t = e.target;
    if (t.dataset.form) {
      let v = t.value;
      if (['odo', 'hn', 'an'].includes(t.dataset.form)) { v = v.replace(/\D/g, ''); if (v !== t.value) t.value = v; }
      this.form[t.dataset.form] = v;
    } else if (t.dataset.filter) {
      let v = t.value;
      if (['an', 'hn'].includes(t.dataset.filter)) { v = v.replace(/\D/g, ''); t.value = v; }
      this.filters[t.dataset.filter] = v;
      clearTimeout(this._ft);
      this._ft = setTimeout(() => this.loadList().catch((er) => window.toast.error(er.message)), t.type === 'date' || t.tagName === 'SELECT' ? 0 : 350);
    } else if (t.dataset.ret === 'odo_after') {
      t.value = t.value.replace(/\D/g, '');
    }
  }

  async onClick(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled || this.busy) return;
    const a = btn.dataset.action;
    switch (a) {
      case 'reload': return this.loadHome();
      case 'back': await this.chk?.flushDraft(); this.trip = null; this.form = null; this.chk = null; return this.loadHome();
      case 'new-trip': return this.startNew(btn.dataset.car);
      case 'submit-new': return this.submitNew();
      case 'open-trip': return this.openTrip(btn.dataset.id);
      case 'submit-return': return this.submitReturn();
      case 'filter-status': this.filters.status = btn.dataset.value; this.render(); return this.loadList().catch((er) => window.toast.error(er.message));
      case 'open-report': return this.openReport();
      case 'cancel-trip': return this.cancelTrip();
    }
  }
}

let tripsPage;
window.initTrips = () => {
  if (!tripsPage) tripsPage = new TripsPage();
  else tripsPage.loadHome();
};

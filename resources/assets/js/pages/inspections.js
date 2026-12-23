// ========================================
// PAGE: INSPECTION (ตรวจเช็คอุปกรณ์ประจำรถตามเวร)
// ========================================
// กติกาเดียวกับ InspectionService::evaluateLine ฝั่ง server (server ตรวจซ้ำทุกครั้ง):
//  กล่อง/รายชิ้น: กรอกเฉพาะ "ใช้ไป/หายไป" (ไม่กรอกวันหมดอายุ) → ระบบตัดแบบ FEFO → ขาดจากมาตรฐาน = ส่งไปหน้าเติมของ
//  ไม่มีวันหมดอายุ: พร้อม/ไม่พร้อมใช้ รายเครื่อง + แบต (ถ้ามีแบต) / แรงดัน PSI (ถ้าวัดแรงดัน) — ไม่ตัดสต็อก

const SHIFT_LABEL = { morning: 'เวรเช้า', afternoon: 'เวรบ่าย', night: 'เวรดึก' };
const ITEM_TYPE_LABEL = { box: 'กล่อง', individual: 'รายชิ้น', non_expiring: 'ไม่มีวันหมดอายุ' };
const RESULT_LABEL = {
  pending: 'ยังไม่ตรวจ',
  complete: 'ตรวจแล้ว',
  needs_refill: 'ของขาด',
  anomaly: 'ผิดปกติ',
};
const EXPIRY_LABEL = { expired: 'หมดอายุแล้ว', soon: 'ใกล้หมดอายุ', ok: '', unknown: 'ไม่ทราบวันหมดอายุ' };

// หน้าตรวจแบ่งเป็นหมวดตามประเภทของ — หน้าละไม่กี่รายการ ไม่ต้องเลื่อนยาวจนหลงว่าตรวจถึงไหน
// ลำดับการ์ดในหน้าตรวจ (หน้าเดียว): กล่อง → รายชิ้น → เครื่อง/ถัง → อื่น ๆ
const GROUP_ORDER = ['box', 'individual', 'non_expiring'];
// ตัวกรองสถานะ "ต้องเติม / มีปัญหา"
const ISSUE_RESULTS = ['needs_refill', 'anomaly', 'error'];
const PIECE_ROW_LIMIT = 30;   // เกินกี่ชิ้นต่อรายการจึงรวมเป็นแถวต่อล็อต
const STEP_NO = { car: 1, who: 2, check: 3, summary: 4 };
const STEP_COUNT = 4;
const LAST_NURSE_KEY = 'inspection.lastNurseId';
const NURSE_LIST_LIMIT = 12;

const STEP_HELP = {
  car: ['แตะที่รถคันที่ต้องการตรวจ', 'ใต้รถแต่ละคันบอกว่าเวรไหนตรวจแล้ว (มีเครื่องหมาย ✓)'],
  who: ['แตะชื่อของท่าน (ถ้าไม่เห็น พิมพ์ชื่อในช่องค้นหา)', 'เลือกเวรที่ตรวจ แล้วกดปุ่ม "เริ่มตรวจ" ด้านล่าง'],
  check: [
    'อุปกรณ์ทั้งหมดอยู่ในหน้านี้ — พิมพ์ชื่อในช่องค้นหา หรือกดปุ่มกรอง (ยังไม่ตรวจ / ประเภท) เพื่อหาเร็วขึ้น',
    'ของแบบกล่อง/รายชิ้น: กดทีละชิ้น "✓ ไม่ได้ใช้" (ยังอยู่บนรถ) หรือ "ใช้ไป/หายไป" — หมายเหตุใส่แยกรายชิ้นได้',
    'เครื่องมือ/ถัง: เลือกสถานะ แล้วเลือกระดับแบตหรือกรอกแรงดัน',
    '"ทุกรายการครบ" (ใช้กับรายการที่แสดงอยู่) = ตั้ง "ไม่ได้ใช้" ให้ของที่ยังไม่กรอก และ "พร้อมใช้" ให้เครื่องที่ไม่มีแบต/แรงดัน (เครื่องที่มีแบต/แรงดันต้องกรอกเอง) — "ล้างค่าที่กรอก" ย้อนกลับเป็นยังไม่ตรวจ',
    'คอลัมน์ "ใช้ / หายไป": ใช้ได้ = ยังอยู่บนรถ, ใช้วันนี้ = ชิ้นที่กด "ใช้ไป/หายไป"',
    'ตรวจครบแล้วกด "ไปหน้าสรุป" ด้านล่าง — ระบบบันทึกร่างให้อัตโนมัติ ออกไปแล้วกลับมาทำต่อได้',
  ],
  summary: ['ดูรายการให้ถูกต้อง ถ้าต้องการแก้ กดปุ่ม "แก้ไข" ข้างรายการนั้น', 'ถ้าถูกต้องแล้ว กด "ยืนยันส่งผลการตรวจ"'],
  done: ['ผลการตรวจถูกบันทึกแล้ว', 'ของที่ต้องเติมจะไปแสดงที่เมนู "เติมของ"'],
};

class InspectionPage {
  constructor() {
    this.session = null;          // {mode, id, car_id, check_date, shift_code, revision, results}
    this.items = [];
    this.vehicles = [];
    this.nurses = [];
    this.selectedCarId = '';
    this.shiftStatus = null;      // ผลจาก /staff/inspections/shifts
    this.step = 'car';            // car | who | check | summary | done
    this.order = [];              // ลำดับ index ของการ์ดในหน้าตรวจ (เรียงตามประเภท)
    this.filter = { q: '', status: 'all', type: '' };   // ตัวกรองหน้าตรวจ (ซ่อนการ์ด ไม่ลบค่าที่กรอก)
    this.inspectorLocked = false;
    this.inspectorLockError = false;
    this.submitting = false;
    this.draftTimer = null;
    this.init();
  }

  async init() {
    this.bindEvents();
    this.goStep('car');
    await this.loadReferenceData();
    this.checkUrlParams();
  }

  async loadReferenceData() {
    try {
      const [vehiclesRes, nursesRes, shiftRes] = await Promise.all([
        window.vehicleApi.getAll(),
        window.nurseApi.getAll(),
        window.staffApi.getShiftStatus(),
      ]);
      this.vehicles = vehiclesRes.data || [];
      this.nurses = nursesRes.data || [];
      this.shiftStatus = shiftRes.data || null;
      window.vehicleRef.remember(this.vehicles);

      const dateEl = document.getElementById('inspectionDate');
      const shiftEl = document.getElementById('inspectionShift');
      if (this.shiftStatus && dateEl && !dateEl.value) {
        dateEl.value = this.shiftStatus.current.check_date;
        dateEl.max = this.shiftStatus.current.check_date;
      }
      this.renderDateText();

      this.renderVehicleSelection();
      this.renderNurseSelect();
      if (this.shiftStatus && shiftEl && !shiftEl.value) {
        this.setShift(this.shiftStatus.current.shift_code);
      } else {
        this.renderShiftHint();
      }
    } catch (error) {
      console.error('Failed to load reference data:', error);
      window.toast.error('โหลดข้อมูลรถ/พยาบาลไม่สำเร็จ: ' + error.message);
    }
  }

  bindEvents() {
    document.getElementById('inspectionStartForm')?.addEventListener('submit', (e) => this.handleStartInspection(e));
    document.getElementById('inspectionDate')?.addEventListener('change', () => {
      this.renderDateText();
      this.refreshShiftStatus();
    });
    document.getElementById('inspectionNurseSearch')?.addEventListener('input', () => this.renderNurseList());
    document.getElementById('inspectionNurseList')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nurse-id]');
      if (btn) this.selectNurse(btn.dataset.nurseId);
    });
    document.querySelector('#inspectionStepWho .wiz-shift')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-shift]');
      if (btn) this.setShift(btn.dataset.shift);
    });
    document.getElementById('inspectionSummary')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-goto]');
      if (btn) this.editItem(Number(btn.dataset.goto));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeHelp();
    });

    const table = document.getElementById('inspectionItemTable');
    if (table) {
      table.addEventListener('input', (e) => this.onFieldInput(e));
      table.addEventListener('click', (e) => this.onCardClick(e));
    }

    // ค้นหา / กรอง ในหน้าตรวจ (ซ่อนการ์ด — ค่าที่กรอกไว้ไม่หาย)
    const search = document.getElementById('inspectionSearch');
    search?.addEventListener('input', UI.debounce(() => {
      this.filter.q = search.value.trim().toLowerCase();
      this.applyFilter();
    }, 150));
    search?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && search.value) {
        e.stopPropagation();
        search.value = '';
        this.filter.q = '';
        this.applyFilter();
      }
    });
    document.getElementById('inspectionTools')?.addEventListener('click', (e) => {
      const status = e.target.closest('[data-chk-status]');
      const type = e.target.closest('[data-chk-type]');
      if (status) this.filter.status = status.dataset.chkStatus;
      else if (type) this.filter.type = type.dataset.chkType;
      else return;
      this.applyFilter();
    });
  }

  // ---------------- ขั้นตอน (step) ----------------

  goStep(step) {
    this.step = step;
    const sections = { car: 'Car', who: 'Who', check: 'Check', summary: 'Summary', done: 'Done' };
    Object.entries(sections).forEach(([key, name]) => {
      document.getElementById('inspectionStep' + name)?.classList.toggle('hidden', key !== step);
    });

    const no = STEP_NO[step];
    const text = document.getElementById('inspectionStepText');
    if (text) {
      text.textContent = no
        ? `ขั้นที่ ${no} จาก ${STEP_COUNT}`
        : 'เสร็จเรียบร้อย';
    }
    document.querySelectorAll('#inspectionStepDots li').forEach((dot, i) => {
      dot.classList.toggle('on', no ? i < no : true);
    });

    // แถบย้อนกลับ/ช่วยเหลือติดใต้หัวเว็บ — ความสูงหัวเว็บต่างกันตามจอ จึงวัดจริง
    const appTop = document.querySelector('.app-top');
    if (appTop) document.documentElement.style.setProperty('--app-top-h', appTop.offsetHeight + 'px');

    const back = document.getElementById('inspectionBackBtn');
    if (back) {
      back.classList.toggle('hidden', step === 'done');
      back.textContent = step === 'car' ? '← หน้าแรก' : '← ย้อนกลับ';
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async back() {
    if (this.step === 'car') {
      if (typeof window.switchTab === 'function') window.switchTab('dashboard');
    } else if (this.step === 'who') {
      this.goStep('car');
    } else if (this.step === 'check') {
      await this.cancelInspection();
    } else if (this.step === 'summary') {
      this.showCheck();
    }
  }

  restart() {
    this.selectedCarId = '';
    this.renderVehicleSelection();
    this.goStep('car');
  }

  openHelp() {
    const overlay = document.getElementById('inspectionHelp');
    const body = document.getElementById('inspectionHelpBody');
    const call = document.getElementById('inspectionHelpCall');
    if (!overlay || !body) return;
    const tel = (document.getElementById('inspectionWizard')?.dataset.helpTel || '').trim();
    body.innerHTML = `<p class="help-lead">หน้านี้ทำอย่างไร</p><ol class="help-steps">${(STEP_HELP[this.step] || []).map(t => `<li>${UI.escape(t)}</li>`).join('')}</ol>`
      + (tel ? '' : '<p class="help-lead">ถ้ายังไม่แน่ใจ กรุณาสอบถามหัวหน้าเวรได้เลย</p>');
    if (call) {
      call.classList.toggle('hidden', !tel);
      call.href = tel ? 'tel:' + tel.replace(/[^\d+]/g, '') : '#';
      call.textContent = `โทรหาเจ้าหน้าที่ ${tel}`;
    }
    overlay.classList.remove('hidden');
    overlay.querySelector('button')?.focus();
  }

  closeHelp() {
    document.getElementById('inspectionHelp')?.classList.add('hidden');
  }

  checkUrlParams() {
    if (this.session) return;   // กำลังตรวจอยู่ — ไม่กระโดดออกจากหน้าตรวจ
    // Dashboard deep-links use "#check?car=..." — the query rides in the hash
    const hash = window.location.hash || '';
    const hashQuery = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
    const params = new URLSearchParams(hashQuery || window.location.search);
    const carId = params.get('car');
    if (carId) this.selectVehicle(carId);
  }

  // ---------------- หน้าเริ่มตรวจ ----------------

  async refreshShiftStatus() {
    const date = document.getElementById('inspectionDate')?.value;
    try {
      const res = await window.staffApi.getShiftStatus(date);
      this.shiftStatus = res.data;
    } catch (error) {
      window.toast.error(error.message);
    }
    this.renderVehicleSelection();
    this.renderShiftHint();
  }

  doneFor(carId) {
    return (this.shiftStatus && this.shiftStatus.done && this.shiftStatus.done[carId]) || {};
  }

  renderVehicleSelection() {
    const container = document.getElementById('inspectionCarGrid');
    if (!container) return;

    // รถ "งดใช้งาน" ยังอยู่ในทะเบียน/ประวัติ แต่ไม่อยู่ในรอบตรวจ — server ตรวจซ้ำที่ startInspection
    const usable = this.vehicles.filter(v => v.status !== 'disabled');
    const hiddenCount = this.vehicles.length - usable.length;

    const cards = usable.map(vehicle => {
      const done = this.doneFor(vehicle.id);
      const shifts = ['morning', 'afternoon', 'night']
        .map(code => `<span class="shift-dot ${done[code] ? 'done' : ''}" title="${SHIFT_LABEL[code]}${done[code] ? ' ตรวจแล้ว' : ' ยังไม่ตรวจ'}">${SHIFT_LABEL[code].replace('เวร', '')}${done[code] ? ' ✓' : ''}</span>`)
        .join('');
      const color = window.vehicleColor(vehicle);
      return `
      <button type="button" class="car-symbol" data-car-id="${UI.escape(vehicle.id)}"
        aria-pressed="${String(vehicle.id) === this.selectedCarId}"
        aria-label="เลือกรถ ${UI.escape(vehiclePlate(vehicle))}"
        style="border-color:${color};box-shadow: inset 0 6px 0 ${color}"
        data-call="inspectionPage.selectVehicle" data-arg="${UI.escape(vehicle.id)}">
        <img src="${this.getVehicleIcon()}" alt="" width="64" height="64">
        ${window.vehicleChip(vehicle)}
        <span class="car-selected-mark">✓</span>
        <span class="car-shifts">${shifts}</span>
      </button>`;
    }).join('');

    container.innerHTML = (cards || '<p class="empty">ยังไม่มีรถที่พร้อมตรวจเช็ค — เพิ่มรถที่แท็บ "ทะเบียนรถ/อุปกรณ์"</p>')
      + (hiddenCount > 0
        ? `<p class="car-grid-note">มีรถที่งดใช้งาน ${hiddenCount} คันไม่แสดงในรายการนี้ (เปิดกลับได้ที่แท็บ "ทะเบียนรถ/อุปกรณ์")</p>`
        : '');
  }

  selectVehicle(carId) {
    const vehicle = this.vehicles.find(v => String(v.id) === String(carId));
    if (vehicle && vehicle.status === 'disabled') {
      window.toast.warning(`รถ ${vehiclePlate(vehicle)} งดใช้งานอยู่ — เปิดกลับที่แท็บ "ทะเบียนรถ/อุปกรณ์" ก่อนเริ่มตรวจ`);
      return;
    }
    this.selectedCarId = String(carId);
    document.querySelectorAll('#inspectionCarGrid .car-symbol').forEach(btn => {
      btn.setAttribute('aria-pressed', btn.dataset.carId === this.selectedCarId);
    });
    const picked = document.getElementById('inspectionPickedCar');
    if (picked && vehicle) picked.innerHTML = `รถที่เลือก: ${window.vehicleChip(vehicle)}`;
    this.renderShiftHint();
    this.goStep('who');
  }

  setShift(code) {
    const input = document.getElementById('inspectionShift');
    if (input) input.value = code || '';
    document.querySelectorAll('#inspectionStepWho [data-shift]').forEach(btn => {
      const on = btn.dataset.shift === code;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    this.renderShiftHint();
  }

  renderDateText() {
    const date = document.getElementById('inspectionDate')?.value;
    const el = document.getElementById('inspectionDateText');
    if (el) el.textContent = date ? UI.formatDateThai(date) : '-';
  }

  renderShiftHint() {
    const hint = document.getElementById('inspectionShiftHint');
    const btn = document.getElementById('inspectionStartBtn');
    if (!hint) return;
    const shift = document.getElementById('inspectionShift')?.value;
    if (!this.selectedCarId || !shift) {
      hint.textContent = '';
      if (btn) btn.textContent = 'เริ่มตรวจ →';
      return;
    }
    const done = this.doneFor(this.selectedCarId)[shift];
    if (done) {
      hint.textContent = `${SHIFT_LABEL[shift]}ตรวจแล้วโดย ${done.nurse_name} — กดปุ่มด้านล่างเพื่อเช็คซ้ำ/แก้ไขผลได้`;
      hint.className = 'shift-hint is-done';
      if (btn) btn.textContent = 'เช็คซ้ำ / แก้ไขผลการตรวจ →';
    } else {
      hint.textContent = `${SHIFT_LABEL[shift]}ยังไม่ได้ตรวจ`;
      hint.className = 'shift-hint';
      if (btn) btn.textContent = 'เริ่มตรวจ →';
    }
  }

  renderNurseSelect() {
    const input = document.getElementById('inspectionNurse');
    if (!input) return;
    this.applyInspectorLock(input);
    if (!this.inspectorLocked && !input.value) {
      let last = null;
      try { last = localStorage.getItem(LAST_NURSE_KEY); } catch (error) { /* ไม่มี storage ก็เลือกเอง */ }
      if (last && this.nurses.some(n => String(n.id) === last && n.active)) input.value = last;
    }
    this.renderNurseList();
  }

  // รายชื่อเป็นปุ่มใหญ่ (แทน dropdown) — คนที่เลือกล่าสุดขึ้นก่อน, ค้นหาด้วยชื่อหรือแผนก
  renderNurseList() {
    const list = document.getElementById('inspectionNurseList');
    const picker = document.getElementById('inspectionNursePicker');
    if (!list) return;
    if (picker) picker.classList.toggle('hidden', this.inspectorLocked || this.inspectorLockError);
    if (this.inspectorLocked || this.inspectorLockError) return;

    const selected = document.getElementById('inspectionNurse')?.value || '';
    const query = (document.getElementById('inspectionNurseSearch')?.value || '').trim().toLowerCase();
    const matches = this.nurses
      .filter(n => n.active)
      .filter(n => !query || `${n.name} ${n.department || ''}`.toLowerCase().includes(query))
      .sort((a, b) => (String(b.id) === selected) - (String(a.id) === selected));
    const shown = matches.slice(0, NURSE_LIST_LIMIT);

    list.innerHTML = shown.length
      ? shown.map(nurse => {
        const on = String(nurse.id) === selected;
        return `<button type="button" class="pick-btn ${on ? 'on' : ''}" data-nurse-id="${UI.escape(nurse.id)}" aria-pressed="${on}">
          <span class="pick-name">${UI.escape(nurse.name)}</span>
          ${nurse.department ? `<span class="pick-sub">${UI.escape(nurse.department)}</span>` : ''}
          ${on ? '<span class="pick-mark" aria-hidden="true">✓</span>' : ''}
        </button>`;
      }).join('')
        + (matches.length > shown.length ? `<p class="wiz-sub">ยังมีอีก ${matches.length - shown.length} รายชื่อ — พิมพ์ชื่อในช่องค้นหาด้านบน</p>` : '')
      : '<p class="empty">ไม่พบชื่อนี้ ลองพิมพ์ใหม่อีกครั้ง</p>';
  }

  selectNurse(nurseId) {
    const input = document.getElementById('inspectionNurse');
    if (!input || this.inspectorLocked) return;
    input.value = String(nurseId);
    try { localStorage.setItem(LAST_NURSE_KEY, String(nurseId)); } catch (error) { /* ไม่จำก็ได้ */ }
    this.renderNurseList();
  }

  getCurrentUserSafe() {
    const authUser = window.auth?.getUser?.();
    if (authUser) return authUser;
    try {
      return JSON.parse(localStorage.getItem('currentUser') || 'null');
    } catch (error) {
      return null;
    }
  }

  // Staff ถูกล็อกกับพยาบาลที่ผูกกับบัญชี (server บังคับซ้ำที่ StaffController::startInspection)
  applyInspectorLock(input) {
    const note = document.getElementById('inspectionNurseLock');
    const user = this.getCurrentUserSafe();
    this.inspectorLocked = false;
    this.inspectorLockError = false;

    if (!user || user.role === 'admin') {
      if (note) note.classList.add('hidden');
      return;
    }

    const nurse = this.nurses.find(n => String(n.id) === String(user.nurse_id || '') && n.active);
    if (nurse) {
      input.value = nurse.id;
      this.inspectorLocked = true;
      if (note) {
        note.textContent = `ผู้ตรวจ: ${nurse.name} (ตามบัญชีที่เข้าสู่ระบบ)`;
        note.className = 'wiz-lock';
      }
    } else {
      input.value = '';
      this.inspectorLockError = true;
      if (note) {
        note.textContent = 'บัญชีนี้ยังไม่ได้เชื่อมกับรายชื่อพยาบาล จึงยังเริ่มตรวจไม่ได้ กรุณาแจ้งผู้ดูแลระบบ';
        note.className = 'wiz-lock is-error';
      }
    }
  }

  getVehicleIcon() {
    // ต้อง URL-encode: double quote ใน data URI จะปิด attribute src ของ <img>
    // ไอคอนรถพยาบาลแบบเส้น (สีเดียวกับ --teal-700 ใน base.css)
    const svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='#1a4f9c' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'><path d='M2 7h11v9H2z'/><path d='M13 10h4l4 4v2h-8'/><circle cx='6' cy='17.5' r='1.8'/><circle cx='17' cy='17.5' r='1.8'/><path d='M7.5 9.5v3M6 11h3'/></svg>";
    return 'data:image/svg+xml,' + encodeURIComponent(svg);
  }

  async handleStartInspection(event, replace = false) {
    if (event) event.preventDefault();
    if (this.inspectorLockError) {
      window.toast.error('บัญชีนี้ยังไม่ได้เชื่อมโยงรายชื่อพยาบาล กรุณาติดต่อผู้ดูแลระบบ');
      return;
    }
    const nurseId = document.getElementById('inspectionNurse')?.value;
    const shift = document.getElementById('inspectionShift')?.value;
    const date = document.getElementById('inspectionDate')?.value;
    if (!this.selectedCarId) {
      this.goStep('car');
      window.toast.warning('กรุณาเลือกรถก่อนนะครับ');
      return;
    }
    if (!nurseId) {
      window.toast.warning('กรุณาแตะชื่อผู้ตรวจก่อนนะครับ');
      document.getElementById('inspectionNurseSearch')?.focus();
      return;
    }
    if (!shift || !date) {
      window.toast.warning('กรุณาเลือกเวรที่ตรวจก่อนนะครับ');
      return;
    }

    const btn = document.getElementById('inspectionStartBtn');
    UI.setLoading(btn, true);
    try {
      const res = await window.staffApi.startInspection({
        car_id: this.selectedCarId, nurse_id: nurseId, shift_code: shift, check_date: date, replace,
      });
      this.openSession(res.data);
    } catch (error) {
      const code = error.data && error.data.code;
      if (error.status === 409 && code === 'DRAFT_EXISTS') {
        const d = error.data.draft || {};
        const ok = await window.confirmDialog(
          `รถคันนี้มีร่างการตรวจของ ${d.nurse_name || 'ผู้ตรวจท่านอื่น'} (${d.check_date || ''} เวร${d.shift_name || '-'}) ค้างอยู่\n` +
          'ต้องการเริ่มการตรวจใหม่แทนที่ร่างนั้นหรือไม่? (ร่างเดิมจะถูกลบ ไม่กระทบยอดคงเหลือ)',
          { confirmText: 'แทนที่ร่างเดิม', danger: true }
        );
        if (ok) await this.handleStartInspection(null, true);
      } else {
        window.toast.error(error.message);
      }
    } finally {
      UI.setLoading(btn, false);
    }
  }

  openSession(data) {
    this.session = data;
    this.items = (data.results || []).map(item => this.initItemState(item));
    this.order = this.buildOrder();
    this.resetFilter();

    const vehicle = this.vehicles.find(v => String(v.id) === String(data.car_id)) || { id: data.car_id, name: data.car_name };
    // ข้อมูลรอบตรวจเป็น pill เรียงแนวนอน (ค่าเดิมทุกตัว: ทะเบียน / ผู้ตรวจ / วันที่ / เวร)
    const infoHtml = `<span class="info-pill is-plate">${window.vehicleChip(vehicle)}</span>
        <span class="info-pill is-nurse">${UI.escape(data.nurse_name)}</span>
        <span class="info-pill is-date">${UI.escape(UI.formatDateThai(data.check_date))}</span>
        <span class="info-pill is-shift shift-badge">${UI.escape(SHIFT_LABEL[data.shift_code] || data.shift_name)}</span>`;
    ['inspectionLoginInfo', 'inspectionSummaryInfo'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = infoHtml;
    });
    // เวรเช้า/บ่าย/ดึก: แสดงผลอย่างเดียวว่าตรวจเวรไหน (เปลี่ยนเวรทำที่ขั้นที่ 2 — ร่างผูกกับเวร)
    const shifts = document.getElementById('inspectionShiftPills');
    if (shifts) {
      shifts.innerHTML = Object.entries(SHIFT_LABEL).map(([code, label]) => {
        const on = code === data.shift_code;
        return `<span class="shift-pill shift-${code}${on ? ' on' : ''}"${on ? ' aria-current="true"' : ''}>${on ? '● ' : ''}${UI.escape(label)}</span>`;
      }).join('');
    }
    const modeNote = document.getElementById('inspectionModeNote');
    if (modeNote) {
      const text = {
        edit: `แก้ไขรายการตรวจเดิม (ครั้งที่แก้ #${data.revision}) — เมื่อบันทึก ระบบจะคำนวณยอดใหม่จากส่วนต่าง ไม่หักซ้ำ และเก็บค่าเดิมไว้ในประวัติ`,
        draft: '↩️ ทำต่อจากร่างที่บันทึกไว้',
        new: '',
      }[data.mode] || '';
      modeNote.textContent = text;
      modeNote.classList.toggle('hidden', !text);
    }

    if (this.items.length) {
      this.showCheck();
    } else {
      window.toast.info('รถคันนี้ยังไม่มีรายการอุปกรณ์ให้ตรวจ — ไปที่หน้าสรุปเพื่อบันทึกได้เลย');
      this.showSummary();
    }
  }

  // ตรวจทุกรายการในหน้าเดียว: เรียงตามประเภท (กล่อง → รายชิ้น → เครื่องมือ → อื่น ๆ) คงลำดับเดิมภายในประเภท
  buildOrder() {
    // ลำดับกลุ่ม (รายการเดียวอยู่กลุ่มเดียว ตามลำดับความสำคัญ): 1 มีแบตเตอรี่ → 2 มีความดัน (PSI) → 3 ไม่มีวันหมดอายุ → 4 มีวันหมดอายุ
    const rank = (item) => {
      if (item.has_battery) return 0;
      if (item.has_pressure) return 1;
      if (item.item_type === 'non_expiring') return 2;
      return 3;
    };
    // กลุ่ม 4: วันหมดอายุใกล้สุดก่อน (ไม่มีข้อมูลวันที่ไว้ท้าย)
    const exp = (item) => (rank(item) === 3 && item.expiry && item.expiry.nearest) ? String(item.expiry.nearest) : '9999-12-31';
    return this.items.map((item, index) => index)
      .sort((a, b) => rank(this.items[a]) - rank(this.items[b])
        || exp(this.items[a]).localeCompare(exp(this.items[b])) || a - b);
  }

  showCheck() {
    this.goStep('check');
    this.renderList();
  }

  resetFilter() {
    this.filter = { q: '', status: 'all', type: '' };
    const search = document.getElementById('inspectionSearch');
    if (search) search.value = '';
  }

  /** การ์ดตรงกับตัวกรองหรือไม่ (ค้นชื่อ + สถานะ + ประเภท) */
  matchesFilter(index) {
    const item = this.items[index];
    const { q, status, type } = this.filter;
    if (q && !String(item.name || '').toLowerCase().includes(q)) return false;
    if (type && (GROUP_ORDER.includes(item.item_type) ? item.item_type : '') !== type) return false;
    if (status === 'all') return true;
    const result = this.evaluate(item).result;
    return status === 'open' ? this.isOpen(result) : ISSUE_RESULTS.includes(result);
  }

  /**
   * ซ่อน/แสดงการ์ดตามตัวกรอง — เรียกเมื่อผู้ใช้เปลี่ยนตัวกรองหรือกด "เช็กทั้งหมด" เท่านั้น
   * (ไม่เรียกตอนกรอกค่า: การ์ดที่กำลังกรอกจะไม่หายไปกลางคันเมื่อสถานะเปลี่ยน)
   */
  applyFilter() {
    let shown = 0;
    document.querySelectorAll('#inspectionItemTable .check-card[data-index]').forEach(card => {
      const match = this.matchesFilter(Number(card.dataset.index));
      card.hidden = !match;
      if (match) shown++;
    });
    document.querySelectorAll('#inspectionTools [data-chk-status]').forEach(btn => {
      const on = btn.dataset.chkStatus === this.filter.status;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#inspectionTools [data-chk-type]').forEach(btn => {
      const on = btn.dataset.chkType === this.filter.type;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    const filtering = !!(this.filter.q || this.filter.type || this.filter.status !== 'all');
    document.getElementById('inspectionFilterEmpty')?.classList.toggle('hidden', !(filtering && this.items.length && shown === 0));
    this.updateCounts();
  }

  /** ตัวเลขบนปุ่มกรอง (นับตามคำค้นปัจจุบัน) — อัปเดตทุกครั้งที่กรอกค่า */
  updateCounts() {
    const q = this.filter.q;
    const nameHit = (item) => !q || String(item.name || '').toLowerCase().includes(q);
    const typeHit = (item) => !this.filter.type || item.item_type === this.filter.type;
    const counts = { all: 0, open: 0, issue: 0 };
    const tcounts = { box: 0, individual: 0, non_expiring: 0 };
    this.items.forEach(item => {
      if (!nameHit(item)) return;
      if (item.item_type in tcounts) tcounts[item.item_type]++;
      if (!typeHit(item)) return;
      const result = this.evaluate(item).result;
      counts.all++;
      if (this.isOpen(result)) counts.open++;
      if (ISSUE_RESULTS.includes(result)) counts.issue++;
    });
    document.querySelectorAll('#inspectionTools [data-chk-count]').forEach(b => { b.textContent = counts[b.dataset.chkCount] ?? 0; });
    document.querySelectorAll('#inspectionTools [data-chk-tcount]').forEach(b => { b.textContent = tcounts[b.dataset.chkTcount] ?? 0; });
  }

  initItemState(item) {
    const units = (item.units || []).map(u => ({ ...u }));
    const state = {
      ...item,
      // ใช้ไป/หายไป: '' = ยังไม่ได้ตรวจรายการนี้ (คำนวณจากปุ่มตรวจรายชิ้น หรือกด "ไม่ได้ใช้" = 0)
      used: item.used === null || item.used === undefined || (!item.confirmed && Number(item.used) === 0) ? '' : String(item.used),
      note: item.note || '',
      units,
      // เครื่องที่ยังไม่ได้ตรวจในรอบนี้ = ยังไม่ตรวจ (ค่าที่โหลดมาเป็นสถานะล่าสุด ไม่ใช่ผลรอบนี้)
      unitTouched: Object.fromEntries(units.map(u => [u.id, !!u.checked])),
    };
    state.pieces = this.isUnitType(state) || this.notStocked(state) ? [] : this.buildPieces(state);
    this.parseNoteToPieces(state);
    return state;
  }

  // ---------------- ตรวจรายชิ้น (กล่อง/รายชิ้น) ----------------
  // 1 ชิ้นบนรถ = 1 แถว {lot_id, qty, state: ''|'ok'|'used'}; ยอด "ใช้ไป/หายไป" (item.used) = ผลรวมของชิ้นที่กด "ใช้ไป/หายไป"
  // ถ้าของในรายการมีเกิน PIECE_ROW_LIMIT ชิ้น จะรวมเป็น 1 แถวต่อล็อต (ใส่จำนวนที่ใช้ไปในแถวนั้นได้)

  buildPieces(item) {
    const round2 = (n) => Math.round(n * 100) / 100;
    const lots = (item.lots || []).map(l => ({ id: String(l.id), qty: round2(Number(l.qty)) })).filter(l => l.qty > 0);
    let total = lots.reduce((s, l) => round2(s + l.qty), 0);
    const extra = round2(Number(item.before || 0) - total);   // ยอดที่ไม่มีล็อตรองรับ (ข้อมูลเก่า)
    const entries = lots.slice();
    if (extra > 0) entries.push({ id: '', qty: extra });
    total = round2(total + Math.max(0, extra));
    const collapse = total > PIECE_ROW_LIMIT;
    const pieces = [];
    entries.forEach(e => {
      if (collapse) { pieces.push({ lot_id: e.id, qty: e.qty, state: '', group: true }); return; }
      let q = e.qty;
      while (q >= 1) { pieces.push({ lot_id: e.id, qty: 1, state: '' }); q = round2(q - 1); }
      if (q > 0) pieces.push({ lot_id: e.id, qty: q, state: '' });
    });
    // คืนค่าจากร่าง/รอบที่แก้: ใช้รายล็อตที่บันทึกไว้ ถ้าไม่มีก็กระจายตามลำดับ FEFO
    if (item.used !== '') {
      const byLot = item.lot_used && typeof item.lot_used === 'object' ? { ...item.lot_used } : null;
      let left = Number(item.used);
      pieces.forEach(p => {
        const cap = byLot ? Number(byLot[p.lot_id] || 0) : left;
        const take = Math.min(p.qty, cap);
        if (take > 0) {
          p.state = 'used';
          if (p.group || take < p.qty) p.usedQty = round2(take);
          if (byLot) byLot[p.lot_id] = round2(cap - take); else left = round2(left - take);
        } else {
          p.state = 'ok';
        }
      });
    }
    return pieces;
  }

  /** หมายเหตุรายชิ้น → ข้อความเดียวของรายการ "ชิ้นที่ 2: …" (ส่ง server / หน้าเติมของ) */
  composeNote(item) {
    return (item.pieces || [])
      .map((p, i) => (String(p.note || '').trim() ? `ชิ้นที่ ${i + 1}: ${String(p.note).trim()}` : ''))
      .filter(Boolean).join(' | ');
  }

  /** ย้อนกลับ: แยกข้อความหมายเหตุที่บันทึกไว้ไปใส่ช่องของแต่ละชิ้น (ข้อความที่ไม่ขึ้นต้น "ชิ้นที่ N:" ไปที่ชิ้นแรก) */
  parseNoteToPieces(item) {
    const pieces = item.pieces || [];
    if (!pieces.length) return;
    String(item.note || '').split(' | ').map(s => s.trim()).filter(Boolean).forEach(seg => {
      const m = seg.match(/^ชิ้นที่ (\d+): ([\s\S]*)$/);
      const target = m && pieces[Number(m[1]) - 1] ? pieces[Number(m[1]) - 1] : pieces[0];
      const text = m && pieces[Number(m[1]) - 1] ? m[2] : seg;
      target.note = target.note ? `${target.note} ${text}` : text;
    });
    item.note = this.composeNote(item);
  }

  pieceUsed(p) {
    return p.state === 'used' ? (p.usedQty ?? p.qty) : 0;
  }

  /** ยอด used ของรายการ = ผลรวมชิ้นที่ใช้ไป เมื่อตรวจครบทุกชิ้น (ยังเหลือชิ้นที่ไม่ได้ตรวจ = '' ยังไม่ตรวจ) */
  syncUsed(item) {
    if (!item.pieces || !item.pieces.length) return;
    if (item.pieces.some(p => p.state === '')) { item.used = ''; return; }
    item.used = String(Math.round(item.pieces.reduce((s, p) => s + this.pieceUsed(p), 0) * 100) / 100);
  }

  /** "ไม่ได้ใช้": ทุกชิ้นตรวจแล้ว ไม่มีชิ้นใดใช้ไป */
  markNoneUsed(item) {
    (item.pieces || []).forEach(p => { p.state = 'ok'; delete p.usedQty; });
    item.used = '0';
  }

  clearUsed(item) {
    (item.pieces || []).forEach(p => { p.state = ''; delete p.usedQty; });
    item.used = '';
  }

  /** รายการรายล็อตที่ใช้ไปสำหรับส่ง server (null = ส่งเฉพาะยอดรวม ตัดแบบ FEFO) */
  lotUsedPayload(item) {
    if (item.used === '' || !item.pieces || !item.pieces.length) return null;
    const out = {};
    for (const p of item.pieces) {
      const u = this.pieceUsed(p);
      if (u <= 0) continue;
      if (!p.lot_id) return null;   // ชิ้นที่ไม่มีล็อตรองรับ → ให้ server ตัด FEFO
      out[p.lot_id] = Math.round(((out[p.lot_id] || 0) + u) * 100) / 100;
    }
    return Object.keys(out).length ? out : null;
  }

  // ---------------- คำนวณผลรายรายการ (ตรงกับ InspectionService::evaluateLine) ----------------

  num(value) {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
  }

  fmt(value) {
    if (value === null || value === undefined || value === '' || Number.isNaN(value)) return '-';
    return String(Math.round(Number(value) * 100) / 100);
  }

  isUnitType(item) {
    return item.item_type === 'non_expiring';
  }

  notStocked(item) {
    return !this.isUnitType(item) && (item.before === null || item.before === undefined);
  }

  unitWord(item) {
    return item.has_pressure ? 'ถัง' : 'เครื่อง';
  }

  evaluate(item) {
    const target = item.target_qty === null || item.target_qty === undefined ? null : Number(item.target_qty);
    const unit = item.unit ? ' ' + item.unit : '';

    if (this.isUnitType(item)) {
      const word = this.unitWord(item);
      const short = target !== null ? Math.max(0, target - item.units.length) : 0;
      if (!item.units.length) {
        if (short > 0) return { result: 'needs_refill', short, text: `ยังไม่มี${word}บนรถ — ต้องเติม ${this.fmt(short)} ${word}` };
        return item.note.trim()
          ? { result: 'complete', text: `ไม่มี${word}บนรถ` }
          : { result: 'pending', text: `ยังไม่มี${word}บนรถ — ระบุหมายเหตุ` };
      }
      const notReady = [];
      let lowBattery = 0;
      let lowPressure = 0;
      for (const u of item.units) {
        const name = u.label || word;
        if (!item.unitTouched[u.id] || !['ready', 'not_ready', 'no_power'].includes(u.status)) {
          return { result: 'pending', text: `ยังไม่ได้ตรวจ ${name}` };
        }
        if (item.has_battery && u.status !== 'no_power' && !(u.battery_level >= 0 && u.battery_level <= item.battery_max_bars)) {
          return { result: 'pending', text: `เลือกระดับแบตของ ${name} (0-${item.battery_max_bars} ขีด)` };
        }
        if (item.has_pressure && (u.pressure_psi === '' || u.pressure_psi === null || u.pressure_psi === undefined || !(Number(u.pressure_psi) >= 0))) {
          return { result: 'pending', text: `กรอกแรงดัน (PSI) ของ ${name}` };
        }
        if (u.status !== 'ready') {
          if (!String(u.note || '').trim()) return { result: 'error', text: `${name}: ไม่พร้อมใช้ ต้องระบุสาเหตุ` };
          notReady.push(name);
          continue;
        }
        // ตรวจแบตและแรงดันแยกกัน (เครื่องเดียวต่ำได้ทั้งสองอย่าง) — กติกาเดียวกับ VehicleStockService::unitLowReasons()
        if (item.has_battery && item.battery_low_bars !== null && u.battery_level <= item.battery_low_bars) lowBattery++;
        if (item.has_pressure && item.o2_low_psi !== null && Number(u.pressure_psi) < item.o2_low_psi) lowPressure++;
      }
      const low = lowBattery + lowPressure;
      if (notReady.length) return { result: 'anomaly', short, notReady, text: `ไม่พร้อมใช้ ${notReady.length} ${word} → ตรวจสอบ/เปลี่ยน` };
      if (short > 0) return { result: 'needs_refill', short, text: `${word}ไม่ครบ ขาด ${this.fmt(short)}` };
      if (low) {
        const parts = [lowBattery && `แบตต่ำ ${lowBattery} ${word}`, lowPressure && `แรงดันต่ำ ${lowPressure} ${word}`].filter(Boolean);
        return { result: 'needs_refill', low, text: `${parts.join(' · ')} → ส่งไปเติม/ชาร์จ` };
      }
      return { result: 'complete', text: 'พร้อมใช้' };
    }

    // ยังไม่ได้จัดขึ้นรถ — ไม่มีอะไรให้ตัด ส่งไปเติมทั้งจำนวนมาตรฐาน
    if (this.notStocked(item)) {
      return target !== null && target > 0
        ? { result: 'needs_refill', short: target, text: `ยังไม่ได้จัดขึ้นรถ — ต้องเติม ${this.fmt(target)}${unit}` }
        : { result: 'complete', text: 'ยังไม่ได้จัดขึ้นรถ' };
    }

    const before = Number(item.before);
    if (item.used === '') {
      const left = (item.pieces || []).filter(p => p.state === '').length;
      return { result: 'pending', text: left
        ? `ตรวจทีละชิ้น (ไม่ได้ใช้ / ใช้ไป-หายไป) — เหลืออีก ${left} ชิ้น`
        : 'ตรวจรายชิ้น หรือกด "ไม่ได้ใช้"' };
    }
    const used = this.num(item.used);
    if (Number.isNaN(used) || used < 0) return { result: 'error', text: 'ต้องเป็นตัวเลขไม่ติดลบ' };
    if (item.item_type === 'individual' && !Number.isInteger(used)) return { result: 'error', text: 'ของแบบชิ้นต้องเป็นจำนวนเต็ม' };
    if (used > before) return { result: 'error', text: `ใช้ไป/หายไปมากกว่าที่มีบนรถ (${this.fmt(before)}${unit})` };
    const left = Math.round((before - used) * 100) / 100;
    const expiredLeft = Number((item.stock && item.stock.expired) || 0);
    const usable = Math.max(0, left - expiredLeft);
    if (target !== null && usable < target) {
      const short = Math.round((target - usable) * 100) / 100;
      return { result: 'needs_refill', used, left, short, text: `คงเหลือ ${this.fmt(left)} • ต้องเติม ${this.fmt(short)}${unit}${expiredLeft ? ` (หมดอายุ ${this.fmt(expiredLeft)})` : ''}` };
    }
    return { result: 'complete', used, left, text: `คงเหลือ ${this.fmt(left)}${unit}` };
  }

  // ---------------- แสดงผล ----------------

  renderList() {
    const container = document.getElementById('inspectionItemTable');
    if (!container) return;
    container.innerHTML = this.order.length
      ? this.order.map(index => `<div class="check-card" data-index="${index}">${this.renderCard(this.items[index], index)}</div>`).join('')
      : '<p class="empty">ไม่มีรายการให้ตรวจ</p>';
    this.applyFilter();
    this.updateProgress();
  }

  canMarkUnused(item) {
    return !this.isUnitType(item) && !this.notStocked(item);
  }

  isOpen(result) {
    return result === 'pending' || result === 'error';
  }

  typeBadge(item) {
    if (item.item_type === 'non_expiring') {
      return item.has_pressure ? 'ไม่มีวันหมดอายุ · PSI' : (item.has_battery ? 'ไม่มีวันหมดอายุ · แบต' : 'ไม่มีวันหมดอายุ');
    }
    return ITEM_TYPE_LABEL[item.item_type] || '';
  }

  // ---- หน้าตา (เฉพาะการนำเสนอ — ไม่เปลี่ยนค่า/field/การคำนวณ) ----

  /** ป้ายสถานะ: ตรวจแล้วมีไอคอนถูก (ข้อความ/สีตาม RESULT_LABEL เดิม) */
  chipHtml(result, fallback = 'แก้ไข') {
    const icon = result === 'complete'
      ? '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="m7 12.5 3.2 3.2L17 9" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : '';
    return `${icon}${UI.escape(RESULT_LABEL[result] || fallback)}`;
  }

  /**
   * 1 แถวของตารางตรวจ: [รายการ/วันหมดอายุ] [บนรถ/มาตรฐาน] [ใช้/หายไป] [หมายเหตุ]
   * ค่า/ช่อง/ปุ่มเดิมทุกตัว (data-field / data-action / data-role) — เปลี่ยนเฉพาะการจัดวาง
   */
  renderCard(item, index) {
    const ev = this.evaluate(item);
    const unit = item.unit ? ' ' + UI.escape(item.unit) : '';
    const std = item.target_qty === null ? UI.escape(item.standard || '-') : this.fmt(item.target_qty);
    const onHand = this.isUnitType(item)
      ? String(item.units.length)
      : (this.notStocked(item) ? '–' : this.fmt(item.before));
    const word = this.isUnitType(item) ? ' ' + this.unitWord(item) : unit;
    const c1 = `
      <div class="chk-c1">
        <strong>${UI.escape(item.name)}</strong>
        <span class="type-badge type-${UI.escape(item.item_type)}">${this.typeBadge(item)}</span>
        <span class="result-chip result-${ev.result}" data-role="chip">${this.chipHtml(ev.result)}</span>
        <span data-role="expflag">${this.expFlag(item)}</span>
      </div>
      ${this.usesPieceList(item)
        // ชื่ออุปกรณ์ที่อยู่บนรถ 1 บรรทัดต่อ 1 ชิ้นจริง (ชื่อซ้ำแสดงซ้ำ ไม่รวม) + มาตรฐาน
        ? `<div class="chk-c2 has-pieces"><span class="chk-c2-label">บนรถ / มาตรฐาน</span>${this.pieceNamesHtml(item)}<div class="chk-std">มาตรฐาน <b>${std}</b>${word}</div></div>`
        : `<div class="chk-c2"><span class="chk-c2-label">บนรถ / มาตรฐาน</span><b>${onHand}</b> / ${std}<small>${word}</small></div>`}`;
    const body = this.isUnitType(item)
      ? `<div class="chk-c3">${this.renderUnits(item)}</div><div class="chk-c4"></div>`
      : this.renderCounted(item, index, ev);
    return c1 + body + `<p class="check-msg msg-${ev.result}" data-role="msg">${UI.escape(ev.text || '')}</p>`;
  }

  /** ป้าย ⚠ EXP ในคอลัมน์รายการ — ใช้สถานะล็อตเดิม (soon / expired) ของของที่ยังเหลือบนรถ */
  expFlag(item) {
    if (this.isUnitType(item)) return '';
    const lots = this.lotsAfterUse(item);
    if (lots.some(l => l.state === 'expired')) return '<span class="exp-flag is-expired" data-exp="1">⚠ มีของหมดอายุ</span>';
    if (lots.some(l => l.state === 'soon')) return `<span class="exp-flag" data-exp="1">⚠ EXP ใกล้หมดอายุ <small>(เตือน ${UI.escape(String(item.warn_days ?? 30))} วัน)</small></span>`;
    return '';
  }

  /**
   * ล็อตที่จะเหลือบนรถหลังตัด "ใช้ไป/หายไป" — จำลองแบบเดียวกับ server (VehicleStockService::consume)
   * lots มาจาก server เรียง FEFO แล้ว: ยังไม่หมดอายุ (วันใกล้สุดก่อน) → ไม่ทราบวันหมดอายุ → หมดอายุแล้ว
   */
  lotsAfterUse(item) {
    return this.lotsSplit(item).filter((lot) => lot.qty > 0);
  }

  /** ทุกล็อตตามลำดับเดิม พร้อม qty ที่เหลือ และ taken = ส่วนที่ถูกตัดจาก "ใช้ไป" (สูตรเดิมของ lotsAfterUse) */
  lotsSplit(item) {
    // ชิ้นที่ผู้ตรวจกด "ใช้ไป/หายไป" ตัดจากล็อตของชิ้นนั้นโดยตรง (ตรงกับ lot_used ที่ส่ง server)
    const byLot = {};
    let assigned = 0;
    (item.pieces || []).forEach((p) => {
      const u = this.pieceUsed(p);
      if (u > 0 && p.lot_id) { byLot[p.lot_id] = Math.round(((byLot[p.lot_id] || 0) + u) * 100) / 100; assigned += u; }
    });
    // ส่วนที่เหลือ (ไม่ได้ระบุล็อต) ตัดแบบ FEFO เหมือน server
    let left = this.num(item.used);
    if (!Number.isFinite(left) || left < 0) left = 0;   // ยังไม่ตรวจครบ (null/'') / กรอกผิด = ยังไม่หักอะไร
    left = Math.max(0, Math.round((left - assigned) * 100) / 100);
    return (item.lots || []).map((lot) => {
      const own = Math.min(byLot[String(lot.id)] || 0, Number(lot.qty));
      const take = Math.round((own + Math.min(left, Number(lot.qty) - own)) * 100) / 100;
      left = Math.round((left - (take - own)) * 100) / 100;
      return { ...lot, qty: Math.round((Number(lot.qty) - take) * 100) / 100, taken: take };
    });
  }

  /** แสดงรายชื่อ/ปุ่มรายชิ้น: ของที่นับเป็นจำนวนและมีชิ้นบนรถ */
  usesPieceList(item) {
    return !this.isUnitType(item) && !this.notStocked(item) && !!(item.pieces && item.pieces.length);
  }

  /** ชื่อที่แสดงต่อ 1 ชิ้น = ชื่อหน่วยของอุปกรณ์ (เช่น กล่อง/ชุด) ถ้าไม่มีใช้ชื่ออุปกรณ์ */
  pieceName(item) {
    return item.unit || item.name;
  }

  pieceNamesHtml(item) {
    const name = UI.escape(this.pieceName(item));
    return `<ul class="piece-names">${item.pieces.map((p) =>
      `<li class="piece-line">${name}${p.group ? ` ×${this.fmt(p.qty)}` : (p.qty < 1 ? ` (${this.fmt(p.qty)})` : '')}</li>`).join('')}</ul>`;
  }

  /**
   * รายการล็อตในคอลัมน์ "ใช้ / หายไป" — แสดงผลอย่างเดียว คำนวณจากข้อมูลเดิม:
   *   ใช้ได้     = ล็อตที่ยังเหลือบนรถหลังตัด "ใช้ไป" (FEFO เดียวกับ server — lotsAfterUse)
   *   ใช้วันนี้   = ส่วนที่ถูกตัดจาก "ใช้ไป" รอบนี้ (ขีดฆ่าวันที่)
   *   หมดอายุ    = ล็อตหมดอายุที่ยังอยู่บนรถ (ต้องนำออก)
   *   (จำนวนที่ขาดแสดงในข้อความใต้แถว "คงเหลือ … • ต้องเติม …" แทน)
   * ผู้ตรวจยังกรอกจำนวนด้วย stepper เหมือนเดิม — pill กดไม่ได้
   */
  stockSummary(item) {
    // ของที่มีชิ้นบนรถ: 1 แถวต่อ 1 ชิ้น พร้อมปุ่มตรวจสอบ/ใช้ไป-หายไป (ดู piecesHtml) — ที่เหลือใช้สรุปรายล็อตแบบเดิม
    if (this.usesPieceList(item)) return this.piecesHtml(item);
    const rows = [];
    // ล็อตวันเดียวกัน + สถานะเดียวกันรวมเป็นบรรทัดเดียว (รายชิ้น 1 ล็อต = 1 ชิ้น) — คงลำดับ FEFO ตามที่ server ส่งมา
    const groups = new Map();
    this.lotsSplit(item).forEach((lot) => {
      const key = `${lot.state}|${lot.expiry_date || ''}`;
      const g = groups.get(key) || { state: lot.state, expiry_date: lot.expiry_date, qty: 0, taken: 0 };
      g.qty = Math.round((g.qty + lot.qty) * 100) / 100;
      g.taken = Math.round((g.taken + lot.taken) * 100) / 100;
      groups.set(key, g);
    });
    groups.forEach((lot) => {
      const leftQty = lot.qty;
      const usedQty = lot.taken;
      const date = lot.state === 'unknown' || !lot.expiry_date ? 'ไม่ทราบวันหมดอายุ' : UI.formatDateThai(lot.expiry_date);
      const dateCls = lot.state === 'expired' || lot.state === 'soon' ? ' is-alert' : '';
      if (leftQty > 0) {
        const pill = lot.state === 'expired'
          ? '<span class="lot-pill pill-expired">หมดอายุ</span>'
          : (lot.state === 'unknown' ? '<span class="lot-pill pill-unknown">ตรวจฉลาก</span>' : '<span class="lot-pill pill-ok">ใช้ได้</span>');
        rows.push(`<li class="lot-row"><span class="lot-date${dateCls}">${UI.escape(date)} <small>(${this.fmt(leftQty)})</small></span>${pill}</li>`);
      }
      if (usedQty > 0) {
        rows.push(`<li class="lot-row is-used"><s class="lot-date">${UI.escape(date)} <small>(${this.fmt(usedQty)})</small></s><span class="lot-pill pill-today">ใช้วันนี้</span></li>`);
      }
    });
    return rows.length ? `<ul class="lot-list-chk">${rows.join('')}</ul>` : '';
  }

  /**
   * รายชิ้นในคอลัมน์ "ใช้ / หายไป": วันหมดอายุ + ป้ายสถานะเดิม (ใช้ได้/หมดอายุ/ตรวจฉลาก) + ปุ่มที่ 3 "ตรวจสอบ"
   *   ตรวจสอบ        = ชิ้นนี้ตรวจแล้ว ยังอยู่บนรถ
   *   ใช้ไป/หายไป    = ชิ้นนี้ถูกใช้ไปหรือหาย (ตัดจากล็อตของชิ้นนี้)
   * แต่ละชิ้นแยกกัน — กดชิ้นหนึ่งไม่กระทบชิ้นอื่น; กดซ้ำเพื่อยกเลิก
   */
  piecesHtml(item) {
    const lotById = new Map((item.lots || []).map((l) => [String(l.id), l]));
    const rows = item.pieces.map((p, i) => {
      const lot = lotById.get(p.lot_id) || { state: 'unknown', expiry_date: null };
      const date = lot.state === 'unknown' || !lot.expiry_date ? 'ไม่ทราบวันหมดอายุ' : UI.formatDateThai(lot.expiry_date);
      const dateCls = lot.state === 'expired' || lot.state === 'soon' ? ' is-alert' : '';
      const used = p.state === 'used';
      const qtyText = p.group || p.qty < 1 ? ` <small>(${this.fmt(p.qty)})</small>` : '';
      const pill = used
        ? '<span class="lot-pill pill-today">ใช้วันนี้</span>'
        : (lot.state === 'expired' ? '<span class="lot-pill pill-expired">หมดอายุ</span>'
          : (lot.state === 'unknown' ? '<span class="lot-pill pill-unknown">ตรวจฉลาก</span>' : '<span class="lot-pill pill-ok">ใช้ได้</span>'));
      const dateHtml = used
        ? `<s class="lot-date">${UI.escape(date)}${qtyText}</s>`
        : `<span class="lot-date${dateCls}">${UI.escape(date)}${qtyText}</span>`;
      // แถวรวมล็อต (ของมากกว่า PIECE_ROW_LIMIT ชิ้น): ระบุจำนวนที่ใช้ไปในล็อตนั้นได้
      const qtyInput = p.group
        ? `<label class="piece-qty">ใช้ไป <input type="number" inputmode="decimal" min="0" max="${UI.escape(String(p.qty))}" step="any" data-field="piece-used" value="${used ? UI.escape(String(p.usedQty ?? p.qty)) : ''}" aria-label="จำนวนที่ใช้ไปในล็อตนี้"></label>`
        : '';
      return `<li class="piece-row${used ? ' is-used' : ''}${p.state === 'ok' ? ' is-checked' : ''}" data-piece="${i}">
        ${dateHtml}${pill}
        <span class="piece-btns">
          <button type="button" class="piece-btn piece-check${p.state === 'ok' ? ' on' : ''}" data-action="piece-ok" aria-pressed="${p.state === 'ok'}">✓ ไม่ได้ใช้</button>
          <button type="button" class="piece-btn piece-use${used ? ' on' : ''}" data-action="piece-used" aria-pressed="${used}">ใช้ไป/หายไป</button>
          ${qtyInput}
        </span>
      </li>`;
    });
    return `<ul class="piece-list">${rows.join('')}</ul>`;
  }

  todayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  renderCounted(item, index, ev = this.evaluate(item)) {
    const id = (f) => `chk-${index}-${f}`;
    if (this.notStocked(item)) {
      return '<div class="chk-c3"><p class="text-sm text-amber-700">ยังไม่มีของนี้บนรถ — จัดขึ้นรถที่ “เติมของ” (ไม่ต้องกรอก)</p></div><div class="chk-c4"></div>';
    }
    // ยอด "ใช้ไป/หายไป" มาจากปุ่มตรวจรายชิ้น (ไม่มีช่องกรอกตัวเลข) — "ไม่ได้ใช้" = ทุกชิ้นตรวจแล้วและไม่มีชิ้นใดใช้ไป
    return `
      <div class="chk-c3">
        <div data-role="expiry">${this.stockSummary(item)}</div>
        ${this.usesPieceList(item) ? '' : `<div class="check-grid">
          <button type="button" class="confirm-btn ${item.used !== '' && Number(item.used) === 0 ? 'on' : ''}" data-action="none-used"
            aria-pressed="${item.used !== '' && Number(item.used) === 0}">✓ ไม่ได้ใช้</button>
        </div>`}
      </div>
      ${this.noteCell(item, id)}`;
  }

  /** ช่องหมายเหตุ: จอกว้างแสดงเต็ม / จอแคบยุบเป็นปุ่ม "หมายเหตุ (n)" กดเพื่อกางหรือพับ (ข้อมูลไม่หาย) */
  noteCell(item, id) {
    const count = this.usesPieceList(item)
      ? item.pieces.filter(p => String(p.note || '').trim()).length
      : (item.note.trim() ? 1 : 0);
    const open = !!item.noteOpen;
    const body = this.usesPieceList(item)
        // หมายเหตุแยกรายชิ้น — แถวสูงเท่าแถวชิ้นในคอลัมน์ 3; เก็บรวมเป็น item.note (ชิ้นที่ N: …) เพื่อส่ง server/หน้าเติมของ
        ? `<div class="chk-c4 piece-notes">${item.pieces.map((p, i) => `
          <div class="piece-note" data-piece="${i}">
            <label for="${id('pnote' + i)}" class="sr-only">หมายเหตุ ${UI.escape(item.name)} ชิ้นที่ ${i + 1}</label>
            <input id="${id('pnote' + i)}" type="text" maxlength="100" data-field="piece-note" value="${UI.escape(p.note || '')}" placeholder="หมายเหตุ ชิ้นที่ ${i + 1}">
          </div>`).join('')}</div>`
        : `<div class="chk-c4">
        <label for="${id('note')}" class="sr-only">หมายเหตุ ${UI.escape(item.name)}</label>
        <textarea id="${id('note')}" rows="2" maxlength="200" data-field="note" placeholder="หมายเหตุ">${UI.escape(item.note.trim())}</textarea>
      </div>`;
    return `<div class="chk-c4-wrap${open ? ' is-open' : ''}">
      <button type="button" class="note-toggle" data-action="note-toggle" aria-expanded="${open}">หมายเหตุ${count ? ` (${count})` : ''} <span aria-hidden="true">${open ? '▴' : '▾'}</span></button>
      ${body}
    </div>`;
  }

  renderUnits(item) {
    const word = this.unitWord(item);
    if (!item.units.length) {
      return `<p class="text-sm text-amber-700">ยังไม่มี${word}บนรถ — เพิ่มที่ “เติมของ”</p>
        <label for="unote-${UI.escape(item.id)}">หมายเหตุ</label>
        <input id="unote-${UI.escape(item.id)}" type="text" maxlength="200" data-field="note" value="${UI.escape(item.note)}">`;
    }
    const statuses = item.has_battery
      ? [['ready', '✓ พร้อมใช้'], ['not_ready', '✗ ไม่พร้อม'], ['no_power', 'เปิดไม่ติด']]   // ⏻ ไม่มีในฟอนต์ (ขึ้นเป็นกล่องว่าง)
      : [['ready', '✓ พร้อมใช้'], ['not_ready', '✗ ไม่พร้อม']];
    return '<div class="unit-list">' + item.units.map((u, ui) => {
      const touched = item.unitTouched[u.id];
      const uid = `u-${UI.escape(u.id)}`;
      const last = u.updated_at ? `<small class="unit-last">ล่าสุด ${u.battery_level !== null && u.battery_level !== undefined ? `แบต ${u.battery_level}/${item.battery_max_bars} ` : ''}${u.pressure_psi !== null && u.pressure_psi !== undefined ? `${u.pressure_psi} PSI ` : ''}• ${UI.escape(UI.formatDateThai(String(u.updated_at).slice(0, 10)))}${u.updated_by ? ' ' + UI.escape(u.updated_by) : ''}</small>` : '';
      const psi = item.has_pressure
        ? `<label for="${uid}-psi">แรงดัน</label>
           <div class="psi-input"><input id="${uid}-psi" type="number" min="0" max="10000" step="1" inputmode="numeric" data-field="unit-psi" value="${touched && u.pressure_psi !== null && u.pressure_psi !== undefined && u.pressure_psi !== '' ? UI.escape(String(u.pressure_psi)) : ''}"><span class="psi-unit">PSI</span></div>
           ${item.o2_low_psi !== null ? `<small>ต่ำเมื่อ &lt; ${item.o2_low_psi} PSI</small>` : ''}`
        : '';
      const bat = item.has_battery && !(u.status === 'no_power' && touched)
        ? `<div class="unit-name">แบตเตอรี่ (ขีด)</div><div class="battery-row" role="group" aria-label="ระดับแบตเตอรี่">
            ${Array.from({ length: item.battery_max_bars + 1 }, (_, k) => k).map(level => `<button type="button" class="bat-btn ${touched && u.battery_level === level ? 'on' : ''} ${item.battery_low_bars !== null && level <= item.battery_low_bars ? 'low' : ''}" data-action="unit-battery" data-value="${level}" aria-pressed="${touched && u.battery_level === level}" aria-label="แบต ${level} จาก ${item.battery_max_bars} ขีด">${level}</button>`).join('')}
          </div>`
        : '';
      return `
      <div class="unit-row ${touched ? '' : 'untouched'}" data-unit="${ui}">
        <div class="unit-name">${UI.escape(u.label || `${word}ที่ ${ui + 1}`)} ${last}</div>
        <div class="seg" role="group" aria-label="สถานะ">
          ${statuses.map(([v, l]) => `<button type="button" class="seg-btn ${v !== 'ready' ? 'danger' : ''} ${touched && u.status === v ? 'on' : ''}" data-action="unit-status" data-value="${v}" aria-pressed="${touched && u.status === v}">${l}</button>`).join('')}
        </div>
        ${bat}${psi}
        <label for="${uid}-note" class="${touched && u.status !== 'ready' ? '' : 'hidden'}">สาเหตุ *</label>
        <input id="${uid}-note" type="text" maxlength="200" class="unit-note ${touched && u.status !== 'ready' ? '' : 'hidden'}" data-field="unit-note" value="${UI.escape(u.note || '')}">
      </div>`;
    }).join('') + '</div>';
  }

  refreshCard(index, opts = {}) {
    const card = document.querySelector(`#inspectionItemTable .check-card[data-index="${index}"]`);
    if (!card) return;
    const ev = this.evaluate(this.items[index]);
    const chip = card.querySelector('[data-role="chip"]');
    if (chip) {
      chip.className = `result-chip result-${ev.result}`;
      chip.innerHTML = this.chipHtml(ev.result, 'กรอกไม่ถูกต้อง');
    }
    const flag = card.querySelector('[data-role="expflag"]');
    if (flag) flag.innerHTML = this.expFlag(this.items[index]);
    const msg = card.querySelector('[data-role="msg"]');
    if (msg) {
      msg.className = `check-msg msg-${ev.result}`;
      msg.textContent = ev.text || '';
    }
    // คำเตือนวันหมดอายุตามของที่ยังเหลือ (ใช้ไปแล้วหายจากรายการ)
    const expiry = card.querySelector('[data-role="expiry"]');
    if (expiry && !(opts.keepPieces && this.usesPieceList(this.items[index]))) expiry.innerHTML = this.stockSummary(this.items[index]);
    const none = card.querySelector('[data-action="none-used"]');
    if (none) {
      const on = this.items[index].used !== '' && Number(this.items[index].used) === 0;
      none.classList.toggle('on', on);
      none.setAttribute('aria-pressed', String(on));
    }
    this.updateProgress();
  }

  updateProgress() {
    const total = this.items.length;
    const left = this.items.filter(item => this.isOpen(this.evaluate(item).result)).length;
    const done = total - left;
    const bar = document.getElementById('inspectionProgressBar');
    if (bar) bar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
    const ptext = document.getElementById('inspectionProgressText');
    if (ptext) ptext.textContent = `${done}/${total}`;
    this.renderExpAlert();
    const sub = document.getElementById('inspectionGroupSub');
    if (sub) sub.textContent = left ? `ตรวจแล้ว ${done} จาก ${total} รายการ · เหลืออีก ${left} รายการ` : `ตรวจครบทั้ง ${total} รายการแล้ว ✓`;
    // แถบล่างติดจอ: เห็นความคืบหน้าตลอดขณะเลื่อนดูการ์ด
    const hint = document.getElementById('inspectionSaveHint');
    if (hint) hint.textContent = left ? `ตรวจแล้ว ${done}/${total} — เหลืออีก ${left} รายการ` : `ครบ ${total}/${total} แล้ว กดปุ่มด้านล่างได้เลย`;
    this.updateCounts();
  }

  /**
   * แถบ "EXP ใกล้หมดอายุ" ด้านบน — รวมจากสถานะล็อตเดิม (soon / expired) ของของที่ยังเหลือบนรถทุกรายการ
   * แสดงผลอย่างเดียว: badge ชื่ออุปกรณ์ + วันหมดอายุ (หมดอายุแล้ว = แดง, ใกล้หมด = ชมพู)
   */
  renderExpAlert() {
    const box = document.getElementById('inspectionExpAlert');
    if (!box) return;
    const badges = [];
    let pieces = 0;
    this.order.forEach(index => {
      const item = this.items[index];
      if (this.isUnitType(item)) return;
      this.lotsAfterUse(item).forEach(lot => {
        if (lot.state !== 'soon' && lot.state !== 'expired') return;
        pieces = Math.round((pieces + lot.qty) * 100) / 100;
        badges.push(`<span class="exp-badge${lot.state === 'expired' ? ' is-expired' : ''}"><span class="exp-name">${UI.escape(item.name)}</span><span class="exp-date">${UI.escape(UI.formatDateThai(lot.expiry_date))}${lot.state === 'expired' ? ' (หมดอายุ)' : ''}</span></span>`);
      });
    });
    box.classList.toggle('hidden', !badges.length);
    if (!badges.length) { box.innerHTML = ''; return; }
    const shown = badges.slice(0, 12).join('') + (badges.length > 12 ? `<span class="exp-badge is-more">+${badges.length - 12}</span>` : '');
    box.innerHTML = `<p class="chk-exp-title">⚠ EXP ใกล้หมดอายุ <b>${this.fmt(pieces)}</b> ชิ้น</p><div class="chk-exp-badges">${shown}</div>`;
  }

  /**
   * "ล้างค่าที่กรอก" ของรายการที่แสดงอยู่ (ตามตัวกรอง) — ทำในหน้าจอเท่านั้น ไม่เรียก backend
   *   ของแบบกล่อง/รายชิ้น → ใช้ไป = ว่าง (ยังไม่ตรวจ)
   *   เครื่อง/ถัง → คืนค่าที่โหลดมาตอนเริ่ม และกลับเป็น "ยังไม่ตรวจ"
   *   หมายเหตุไม่ถูกลบ — ร่างอัตโนมัติบันทึกสถานะใหม่ตามปกติ
   */
  async clearEntries() {
    const visible = this.order.filter(index => this.matchesFilter(index));
    const targets = visible.filter(index => {
      const item = this.items[index];
      return (this.canMarkUnused(item) && item.used !== '')
        || (this.isUnitType(item) && Object.values(item.unitTouched).some(Boolean));
    });
    if (!targets.length) {
      window.toast.info('รายการที่แสดงอยู่ยังไม่มีค่าที่กรอก');
      return;
    }
    const ok = await window.confirmDialog(
      `ล้างจำนวนใช้ไปและผลตรวจเครื่องของ ${targets.length} รายการที่แสดงอยู่ ให้กลับเป็น "ยังไม่ตรวจ"? (หมายเหตุไม่ถูกลบ)`,
      { title: 'ล้างค่าที่กรอก', confirmText: 'ล้างค่า' }
    );
    if (!ok) return;
    const original = new Map((this.session?.results || []).map(r => [String(r.id), r]));
    targets.forEach(index => {
      const item = this.items[index];
      if (this.isUnitType(item)) {
        const fresh = this.initItemState(original.get(String(item.id)) || item);
        item.units = fresh.units;
        item.unitTouched = Object.fromEntries(fresh.units.map(u => [u.id, false]));
      } else {
        this.clearUsed(item);
      }
    });
    this.renderList();
    this.scheduleDraft();
    window.toast.success(`ล้างค่าที่กรอก ${targets.length} รายการแล้ว`);
  }

  // ---------------- การกรอก ----------------

  onFieldInput(event) {
    const el = event.target;
    const field = el.dataset.field;
    const card = el.closest('.check-card');
    if (!field || !card) return;
    const index = Number(card.dataset.index);
    const item = this.items[index];
    if (field === 'unit-note' || field === 'unit-psi') {
      const unit = item.units[Number(el.closest('.unit-row').dataset.unit)];
      if (field === 'unit-note') unit.note = el.value;
      else {
        unit.pressure_psi = el.value === '' ? '' : Number(el.value);
        if (!item.unitTouched[unit.id]) {
          item.unitTouched[unit.id] = true;
          if (!['ready', 'not_ready'].includes(unit.status)) unit.status = '';
        }
      }
    } else if (field === 'piece-note') {
      item.pieces[Number(el.closest('.piece-note').dataset.piece)].note = el.value;
      item.note = this.composeNote(item);
      this.refreshCard(index, { keepPieces: true });
      this.scheduleDraft();
      return;
    } else if (field === 'piece-used') {
      // แถวรวมล็อต (ของมาก): กรอกจำนวนที่ใช้ไปในล็อตนั้น — 0/ว่าง = ตรวจแล้วไม่ใช้
      const piece = item.pieces[Number(el.closest('.piece-row').dataset.piece)];
      const raw = el.value === '' ? 0 : Number(el.value);
      const qty = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), piece.qty) : 0;
      if (qty > 0) { piece.state = 'used'; piece.usedQty = Math.round(qty * 100) / 100; } else { piece.state = 'ok'; delete piece.usedQty; }
      this.syncUsed(item);
      this.refreshCard(index, { keepPieces: true });
      this.scheduleDraft();
      return;
    } else {
      item[field] = el.value;
    }
    this.refreshCard(index);
    this.scheduleDraft();
  }

  onCardClick(event) {
    const btn = event.target.closest('[data-action]');
    const card = event.target.closest('.check-card');
    if (!btn || !card) return;
    const index = Number(card.dataset.index);
    const item = this.items[index];
    const action = btn.dataset.action;

    if (action === 'note-toggle') {
      // พับ/กางหมายเหตุ (จอแคบ) — ไม่แตะค่า ไม่ต้องบันทึกร่าง
      item.noteOpen = !item.noteOpen;
      card.innerHTML = this.renderCard(item, index);
      card.querySelector('.note-toggle + * input, .note-toggle + * textarea')?.focus();
      return;
    }
    if (action === 'none-used') {
      this.markNoneUsed(item);
    } else if (action === 'piece-ok' || action === 'piece-used') {
      // ตรวจรายชิ้น: เปลี่ยนเฉพาะชิ้นที่กด (กดซ้ำ = ยกเลิกกลับเป็นยังไม่ตรวจ) แล้วรวมยอดใช้ไปใหม่
      const piece = item.pieces[Number(btn.closest('.piece-row').dataset.piece)];
      const target = action === 'piece-ok' ? 'ok' : 'used';
      piece.state = piece.state === target ? '' : target;
      if (piece.state !== 'used') delete piece.usedQty;
      this.syncUsed(item);
    } else if (action === 'unit-status' || action === 'unit-battery') {
      const unit = item.units[Number(btn.closest('.unit-row').dataset.unit)];
      if (!item.unitTouched[unit.id]) {
        // แตะครั้งแรก: ค่าที่ยังไม่ได้เลือกในรอบนี้ต้องเลือกเอง (ไม่ใช้ค่าค้างจากรอบก่อนโดยไม่รู้ตัว)
        item.unitTouched[unit.id] = true;
        if (action === 'unit-status') { unit.battery_level = null; unit.pressure_psi = ''; } else unit.status = '';
      }
      if (action === 'unit-status') unit.status = btn.dataset.value;
      else unit.battery_level = Number(btn.dataset.value);
    } else {
      return;
    }
    card.innerHTML = this.renderCard(item, index);
    this.updateProgress();
    this.scheduleDraft();
  }

  /**
   * "ทุกรายการครบ" — ใช้กับการ์ดที่ตัวกรองแสดงอยู่เท่านั้น และไม่ทับค่าที่กรอกไว้แล้ว
   *   - ของแบบกล่อง/รายชิ้นที่ยังไม่กรอก → "ไม่ได้ใช้" (0)
   *   - เครื่อง/ถังที่ไม่มีแบตและแรงดัน + ยังไม่ได้ตรวจ → "พร้อมใช้"
   *   - เครื่องที่มีแบต/แรงดัน → ต้องอ่านค่าจากของจริง ไม่ตั้งให้ (แจ้งจำนวนที่เหลือให้กรอกเอง)
   */
  checkAll() {
    const visible = this.order.filter(index => this.matchesFilter(index)).map(index => this.items[index]);
    let counted = 0;
    let units = 0;
    let manual = 0;
    visible.forEach(item => {
      if (this.canMarkUnused(item) && item.used === '') {
        this.markNoneUsed(item);
        counted++;
      } else if (this.isUnitType(item)) {
        item.units.forEach(u => {
          if (item.unitTouched[u.id]) return;
          if (item.has_battery || item.has_pressure) { manual++; return; }
          item.unitTouched[u.id] = true;
          u.status = 'ready';
          units++;
        });
      }
    });
    if (!counted && !units) {
      window.toast.info(manual
        ? `ไม่มีรายการที่เช็กให้ได้ — เครื่อง/ถัง ${manual} เครื่องต้องเลือกระดับแบตหรือกรอกแรงดันเอง`
        : 'รายการที่แสดงอยู่กรอกครบแล้ว');
      return;
    }
    this.renderList();
    this.scheduleDraft();
    const parts = [counted && `ตั้ง "ไม่ได้ใช้" ${counted} รายการ`, units && `ตั้ง "พร้อมใช้" ${units} เครื่อง`].filter(Boolean).join(' และ ');
    window.toast.success(`${parts} แล้ว — ถ้ามีรายการที่ใช้ไป แก้ได้เลย`
      + (manual ? ` (เครื่อง/ถัง ${manual} เครื่องต้องกรอกแบต/แรงดันเอง)` : ''), manual ? 7000 : undefined);
  }

  // ปุ่ม "ไปหน้าสรุป": ต้องตรวจครบทุกรายการก่อน — ถ้ายังไม่ครบ พาไปที่รายการแรกที่ค้าง (ล้างตัวกรองถ้าการ์ดถูกซ่อน)
  next() {
    const open = this.order
      .map(index => ({ index, ev: this.evaluate(this.items[index]) }))
      .filter(({ ev }) => this.isOpen(ev.result));
    if (open.length) {
      const first = open[0];
      window.toast.warning(`ยังตรวจไม่ครบ ${open.length} รายการ — ${this.items[first.index].name}: ${first.ev.text}`);
      this.focusCard(first.index);
      return;
    }
    this.showSummary();
  }

  focusCard(index) {
    let card = document.querySelector(`#inspectionItemTable .check-card[data-index="${index}"]`);
    if (!card) return;
    if (card.hidden) {
      // การ์ดถูกตัวกรองซ่อน → ล้างตัวกรองแล้วค่อยพาไป
      this.resetFilter();
      this.applyFilter();
      card = document.querySelector(`#inspectionItemTable .check-card[data-index="${index}"]`);
    }
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('is-focus');
    setTimeout(() => card.classList.remove('is-focus'), 2500);
  }

  editItem(index) {
    this.showCheck();
    setTimeout(() => this.focusCard(index), 300);
  }

  // ---------------- ร่าง / บันทึก ----------------

  payloadLines() {
    return this.items.map(item => ({
      id: item.id,
      used: item.used === '' ? 0 : item.used,
      confirmed: item.used !== '',   // ร่าง: แยก "ยังไม่ตรวจ" กับ "ไม่ได้ใช้ (0)"
      lot_used: this.lotUsedPayload(item),   // ใช้ไป/หายไปรายล็อตตามชิ้นที่ตรวจ (null = ตัดแบบ FEFO)
      note: item.note.trim(),
      units: item.units
        .filter(u => item.unitTouched[u.id])
        .map(u => ({
          id: u.id, status: u.status, note: u.note || '',
          battery_level: u.battery_level, pressure_psi: u.pressure_psi === '' ? null : u.pressure_psi,
        })),
    }));
  }

  scheduleDraft() {
    if (!this.session || this.session.mode === 'edit') return;   // รายการที่บันทึกแล้วไม่มีร่าง
    clearTimeout(this.draftTimer);
    const note = document.getElementById('inspectionAutosaveNote');
    if (note) note.textContent = 'กำลังจะบันทึกร่าง…';
    this.draftTimer = setTimeout(() => this.saveDraft(), 1500);
  }

  async saveDraft() {
    if (!this.session || this.session.mode === 'edit') return;
    const note = document.getElementById('inspectionAutosaveNote');
    try {
      await window.staffApi.saveDraft({ car_id: this.session.car_id, results: this.payloadLines() });
      if (note) note.textContent = 'บันทึกร่างอัตโนมัติแล้ว ' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    } catch (error) {
      if (note) note.textContent = 'บันทึกร่างไม่สำเร็จ: ' + error.message;
    }
  }

  // หน้าสรุปก่อนส่ง: แสดงเฉพาะรายการที่ต้องสนใจ (ใช้ไป / ต้องเติม / ไม่พร้อมใช้ / แบตหรือแรงดันต่ำ) พร้อมปุ่มแก้ไข
  showSummary() {
    const container = document.getElementById('inspectionSummary');
    if (container) {
      const unitOf = (item) => (item.unit ? ' ' + item.unit : '');
      const evs = this.items.map((item, index) => ({ item, index, ev: this.evaluate(item) }));
      const open = evs.filter(({ ev }) => this.isOpen(ev.result));
      const groups = [
        ['is-bad', 'ยังตรวจไม่เสร็จ', open.map(({ item, index, ev }) => [index, `${item.name} — ${ev.text}`])],
        ['', 'ใช้ไป / หายไป', evs.filter(({ ev }) => ev.used > 0).map(({ item, index, ev }) => [index, `${item.name} — ใช้ไป ${this.fmt(ev.used)}${unitOf(item)}`])],
        ['is-warn', 'ต้องเติม', evs.filter(({ ev }) => ev.short > 0).map(({ item, index, ev }) => [index, `${item.name} — เติม ${this.fmt(ev.short)}${unitOf(item)}`])],
        ['is-bad', 'ไม่พร้อมใช้', evs.filter(({ ev }) => ev.notReady).map(({ item, index, ev }) => [index, `${item.name} (${ev.notReady.join(', ')})`])],
        ['is-warn', 'แบต / แรงดันต่ำ', evs.filter(({ ev }) => ev.low).map(({ item, index }) => [index, item.name])],
      ].filter(([, , rows]) => rows.length);

      const done = evs.length - open.length;
      container.innerHTML = `<div class="sum-block is-ok"><p class="sum-title">ตรวจแล้ว ${done} จาก ${evs.length} รายการ</p></div>`
        + groups.map(([cls, title, rows]) => `
          <div class="sum-block ${cls}">
            <p class="sum-title">${title} ${rows.length} รายการ</p>
            <ul class="sum-list">${rows.map(([index, text]) => `
              <li><span>${UI.escape(text)}</span><button type="button" class="small-btn gray" data-goto="${index}">แก้ไข</button></li>`).join('')}
            </ul>
          </div>`).join('')
        + (groups.length ? '' : '<div class="sum-block is-ok"><p class="sum-title">ไม่มีของที่ใช้ไปหรือขาด</p></div>');

      const submit = document.getElementById('inspectionSubmitBtn');
      if (submit) submit.disabled = open.length > 0;
    }
    this.goStep('summary');
  }

  async submitInspection() {
    if (!this.session || this.submitting) return;   // กันกดซ้ำระหว่างส่ง
    const evs = this.items.map((item, index) => ({ item, index, ev: this.evaluate(item) }));
    const notReady = evs.filter(({ ev }) => this.isOpen(ev.result));
    if (notReady.length) {
      window.toast.warning(`ยังตรวจไม่ครบ ${notReady.length} รายการ — ${notReady[0].item.name}: ${notReady[0].ev.text}`);
      this.editItem(notReady[0].index);
      return;
    }

    clearTimeout(this.draftTimer);
    this.submitting = true;
    const btn = document.getElementById('inspectionSubmitBtn');
    UI.setLoading(btn, true);
    try {
      const res = await window.staffApi.submitInspection({
        car_id: this.session.car_id,
        check_id: this.session.id,
        mode: this.session.mode === 'edit' ? 'edit' : 'new',
        revision: this.session.revision,
        results: this.payloadLines(),
      });
      const refill = (res.data || {}).refill || {};
      const vehicle = this.vehicles.find(v => String(v.id) === String(this.session.car_id));
      const doneText = document.getElementById('inspectionDoneText');
      if (doneText) {
        doneText.textContent = `รถ ${vehicle ? vehiclePlate(vehicle) : this.session.car_name || ''} · ${SHIFT_LABEL[this.session.shift_code] || ''} — `
          + (refill.created
            ? `ระบบส่งของที่ต้องเติม ${refill.line_count} รายการไปที่เมนู "เติมของ" แล้ว`
            : 'ไม่มีของที่ต้องเติม');
      }
      this.closeSession('done');
      await this.refreshShiftStatus();
    } catch (error) {
      const list = error.data && Array.isArray(error.data.errors) ? '\n• ' + error.data.errors.slice(0, 5).join('\n• ') : '';
      window.toast.error('ส่งไม่สำเร็จ ข้อมูลที่กรอกไว้ยังอยู่ครบ ลองกดอีกครั้งได้เลย — ' + error.message + list, 9000);
      if (error.data && error.data.code === 'STALE_REVISION') this.closeSession('car');
    } finally {
      this.submitting = false;
      UI.setLoading(btn, false);
    }
  }

  closeSession(step = 'who') {
    this.session = null;
    this.items = [];
    this.order = [];
    this.resetFilter();
    if (step === 'done' || step === 'car') {
      this.selectedCarId = '';
      this.renderVehicleSelection();
    }
    this.goStep(step);
  }

  async cancelInspection() {
    const text = this.session && this.session.mode === 'edit'
      ? 'ยังแก้ไขไม่เสร็จ ต้องการออกจริงไหม? (ผลการตรวจเดิมจะไม่เปลี่ยน)'
      : 'ยังตรวจไม่เสร็จ ต้องการออกจริงไหม? (ระบบเก็บร่างไว้ให้ กลับมาทำต่อได้)';
    if (!(await window.confirmDialog(text, { confirmText: 'ออก', cancelText: 'ตรวจต่อ' }))) return;
    if (this.session && this.session.mode !== 'edit') await this.saveDraft();
    this.closeSession();
  }
}

// Initialize
let inspectionPage;
document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('tabContentCheck') && !document.getElementById('tabContentCheck').classList.contains('hidden')) {
    inspectionPage = new InspectionPage();
    window.inspectionPage = inspectionPage;
  }
});

// Export for tab switching
window.initInspection = () => {
  if (!inspectionPage) {
    inspectionPage = new InspectionPage();
    window.inspectionPage = inspectionPage;
  } else {
    inspectionPage.refreshShiftStatus();
    inspectionPage.checkUrlParams();
  }
};

// Global functions for inline handlers
window.checkAllInspection = () => inspectionPage?.checkAll();
window.clearInspectionEntries = () => inspectionPage?.clearEntries();
window.submitInspection = () => inspectionPage?.submitInspection();
window.cancelInspection = () => inspectionPage?.cancelInspection();
window.inspectionBack = () => inspectionPage?.back();
window.inspectionNext = () => inspectionPage?.next();
window.inspectionRestart = () => inspectionPage?.restart();
window.openInspectionHelp = () => inspectionPage?.openHelp();
window.closeInspectionHelp = () => inspectionPage?.closeHelp();

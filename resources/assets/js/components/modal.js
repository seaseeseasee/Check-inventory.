// ========================================
// COMPONENTS: Modal
// ========================================

class Modal {
  constructor(options = {}) {
    this.id = options.id || 'modal-' + UI.uid();
    this.title = options.title || '';
    this.content = options.content || '';
    this.size = options.size || 'md'; // sm, md, lg, xl
    this.closable = options.closable !== false;
    this.onClose = options.onClose || (() => {});
    this.element = null;
  }

  render() {
    const sizeClasses = {
      sm: 'max-w-md',
      md: 'max-w-lg',
      lg: 'max-w-2xl',
      xl: 'max-w-4xl',
    };

    // Content is an HTML template from the caller (same contract as setContent);
    // dynamic values inside templates are UI.escape'd at the call site.
    const body = UI.create('div', { class: 'sheet-body' });
    if (this.content instanceof Node) {
      body.appendChild(this.content);
    } else {
      body.innerHTML = this.content;
    }

    this.element = UI.create('div', {
      id: this.id,
      class: 'sheet-overlay hidden',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': `${this.id}-title`,
    }, [
      UI.create('div', {
        class: `sheet ${sizeClasses[this.size]}`,
      }, [
        UI.create('h3', {
          id: `${this.id}-title`,
          class: 'text-lg font-semibold text-teal-800 mb-4',
        }, this.title),
        body,
        UI.create('div', {
          class: 'sheet-actions mt-4',
        }, [
          this.closable ? UI.create('button', {
            type: 'button',
            class: 'small-btn gray flex-1',
            onclick: () => this.close(),
          }, 'ยกเลิก') : null,
        ].filter(Boolean)),
      ]),
    ]);

    document.body.appendChild(this.element);
    return this;
  }

  open() {
    if (!this.element) this.render();
    UI.show(this.element);
    // Focus first focusable element
    setTimeout(() => {
      const focusable = this.element?.querySelector('input, select, textarea, button:not(.gray)');
      if (focusable) focusable.focus();
    }, 100);
    
    // Prevent body scroll
    document.body.style.overflow = 'hidden';
  }

  close() {
    if (this.element) {
      UI.hide(this.element);
      document.body.style.overflow = '';
      this.onClose();
    }
  }

  destroy() {
    this.close();
    if (this.element && this.element.parentNode) {
      this.element.parentNode.removeChild(this.element);
    }
    this.element = null;
  }

  setContent(content) {
    this.content = content;
    if (this.element) {
      const body = this.element.querySelector('.sheet-body');
      if (body) body.innerHTML = content;
    }
  }

  setTitle(title) {
    this.title = title;
    if (this.element) {
      const titleEl = this.element.querySelector('h3');
      if (titleEl) titleEl.textContent = title;
    }
  }
}

// Simple confirm dialog
window.confirmDialog = async (message, options = {}) => {
  return new Promise((resolve) => {
    const modal = new Modal({
      title: options.title || 'ยืนยันการดำเนินการ',
      content: `<p class="mb-4">${UI.escape(message)}</p>`,
      size: 'sm',
      onClose: () => resolve(false),
    }).render();

    // tone: 'ok' = ปุ่มยืนยันสีเขียว (งานปกติ เช่น บันทึกยอด) | ค่าเริ่มต้น = สีแดง (ลบ/ปิดใช้งาน)
    const confirmBg = options.tone === 'ok' ? 'var(--ok)' : 'var(--bad)';
    const actions = modal.element.querySelector('.sheet-actions');
    actions.innerHTML = `
      <button type="button" class="small-btn gray flex-1" data-action="cancel">${UI.escape(options.cancelText || 'ยกเลิก')}</button>
      <button type="button" class="flex-1" style="background: ${confirmBg};" data-action="confirm">${UI.escape(options.confirmText || 'ยืนยัน')}</button>
    `;

    actions.querySelector('[data-action="cancel"]').onclick = () => {
      // Resolve before close(): onClose also resolves(false), and the first
      // resolution wins — closing first would swallow the "confirm" = true
      resolve(false);
      modal.close();
    };
    actions.querySelector('[data-action="confirm"]').onclick = () => {
      resolve(true);
      modal.close();
    };

    modal.open();
  });
};

// Simple prompt dialog
window.promptDialog = async (message, defaultValue = '', options = {}) => {
  return new Promise((resolve) => {
    const modal = new Modal({
      title: options.title || 'กรอกข้อมูล',
      content: `
        <p class="mb-4">${UI.escape(message)}</p>
        <input type="text" id="prompt-input" value="${UI.escape(defaultValue)}" class="w-full" placeholder="${UI.escape(options.placeholder || '')}">
      `,
      size: 'sm',
      onClose: () => resolve(null),
    }).render();

    const input = modal.element.querySelector('#prompt-input');
    const actions = modal.element.querySelector('.sheet-actions');
    actions.innerHTML = `
      <button type="button" class="small-btn gray flex-1" data-action="cancel">${UI.escape(options.cancelText || 'ยกเลิก')}</button>
      <button type="button" class="flex-1" data-action="confirm">${UI.escape(options.confirmText || 'ตกลง')}</button>
    `;

    const finish = (value) => {
      modal.close();
      resolve(value);
    };

    actions.querySelector('[data-action="cancel"]').onclick = () => finish(null);
    actions.querySelector('[data-action="confirm"]').onclick = () => finish(input.value);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') finish(input.value);
      if (e.key === 'Escape') finish(null);
    };

    modal.open();
    setTimeout(() => input.focus(), 100);
  });
};

// Alert dialog
window.alertDialog = async (message, options = {}) => {
  return new Promise((resolve) => {
    const modal = new Modal({
      title: options.title || 'แจ้งเตือน',
      content: `<p class="mb-4">${UI.escape(message)}</p>`,
      size: 'sm',
      onClose: () => resolve(),
    }).render();

    const actions = modal.element.querySelector('.sheet-actions');
    actions.innerHTML = `
      <button type="button" class="flex-1" data-action="ok">${UI.escape(options.okText || 'ตกลง')}</button>
    `;

    actions.querySelector('[data-action="ok"]').onclick = () => {
      modal.close();
      resolve();
    };

    modal.open();
  });
};

// ---------- รูปอุปกรณ์: รูปย่อ → กดแล้วขยาย ----------

/** ปุ่มรูปย่อของอุปกรณ์ ('' ถ้าไม่มีรูป) — ใช้ร่วมกันทั้งหน้าตรวจเช็กและหน้าจัดการรถ */
window.itemPhotoThumb = (item) => (item.photo_v
  ? `<button type="button" class="item-photo" data-photo="${UI.escape(window.vehicleApi.photoUrl(item.id, item.photo_v))}" data-photo-title="${UI.escape(item.name)}" aria-label="ดูรูปขยาย ${UI.escape(item.name)}"><img src="${UI.escape(window.vehicleApi.photoUrl(item.id, item.photo_v, 'thumb'))}" alt="" loading="lazy" width="64" height="64"></button>`
  : '');

window.photoDialog = (src, title) => {
  const opener = document.activeElement;
  const img = UI.create('img', { src, alt: title, class: 'photo-full' });
  const modal = new Modal({ title, content: img, size: 'xl' }).render();
  const overlay = modal.element;
  overlay.classList.add('photo-overlay');
  const actions = overlay.querySelector('.sheet-actions');
  actions.innerHTML = '<button type="button" data-action="close">ปิด</button>';
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    modal.destroy();
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  };
  img.addEventListener('error', () => { img.replaceWith(UI.create('p', { class: 'empty' }, 'เปิดรูปไม่สำเร็จ ลองใหม่อีกครั้ง')); });
  overlay.addEventListener('click', (e) => { if (e.target === overlay || e.target.closest('[data-action="close"]')) close(); });
  document.addEventListener('keydown', onKey);
  modal.open();
};

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-photo]');
  if (btn) window.photoDialog(btn.dataset.photo, btn.dataset.photoTitle || '');
});

// Export
window.Modal = Modal;
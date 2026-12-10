(() => {
  const toastEl = document.getElementById('toast');
  let timer;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(() => toastEl.classList.remove('show'), 1800);
  }

  document.addEventListener('click', async (event) => {
    const closeBtn = event.target.closest('[data-close-qr]');
    if (closeBtn) {
      closeBtn.closest('dialog')?.close();
      return;
    }
    const copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      try {
        await navigator.clipboard.writeText(copyBtn.dataset.copy || '');
        showToast('已复制到剪贴板');
      } catch {
        showToast('复制失败，请手动复制');
      }
      return;
    }
    const qrBtn = event.target.closest('[data-qr]');
    if (qrBtn) {
      const dlg = document.getElementById('qr-dlg');
      const title = document.getElementById('qr-title');
      const body = document.getElementById('qr-body');
      if (dlg && title && body) {
        title.textContent = qrBtn.dataset.title || '节点二维码';
        body.innerHTML = atob(qrBtn.dataset.qr || '');
        dlg.showModal();
      }
    }
  });
})();

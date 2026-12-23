/**
 * Tactile Touch + Mouse + Keyboard + Numeric Input Gauge Controller.
 * Bidirectionally synchronizes a pointer-draggable track, numeric <input>, step buttons, and optional presets.
 */

export function clampGauge(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 50;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function createGaugeController({
  trackEl,
  fillEl,
  thumbEl,
  inputEl,
  stepButtons = [],
  presetButtons = [],
  initialValue = 50,
  onChange = () => {}
}) {
  let value = clampGauge(initialValue);
  let isDragging = false;

  function renderVisuals(val) {
    const pct = `${val}%`;
    fillEl.style.width = pct;
    fillEl.style.backgroundPosition = `${val}% 0%`;
    thumbEl.style.left = pct;

    // Subtle thumb border tint reflecting spectrum position
    if (val <= 35) {
      thumbEl.style.borderColor = '#1C64B5';
    } else if (val >= 65) {
      thumbEl.style.borderColor = '#D64527';
    } else {
      thumbEl.style.borderColor = '#141A24';
    }

    trackEl.setAttribute('aria-valuenow', String(val));

    if (document.activeElement !== inputEl) {
      inputEl.value = String(val);
    }

    presetButtons.forEach((btn) => {
      const presetVal = Number(btn.dataset.preset);
      btn.classList.toggle('is-active', presetVal === val);
    });
  }

  function setValue(nextVal, { emit = true, syncInput = true } = {}) {
    const clamped = clampGauge(nextVal);
    const changed = clamped !== value;
    value = clamped;

    renderVisuals(value);
    if (syncInput) {
      inputEl.value = String(value);
    }

    if (emit && changed) {
      onChange(value);
    }
  }

  function valueFromClientX(clientX) {
    const rect = trackEl.getBoundingClientRect();
    if (rect.width <= 0) return value;
    const ratio = (clientX - rect.left) / rect.width;
    return clampGauge(ratio * 100);
  }

  // Pointer Events cover both touch (finger drag/tap) and mouse cleanly
  function handlePointerDown(e) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    isDragging = true;
    trackEl.classList.add('is-dragging');
    try {
      trackEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture unavailable
    }
    const next = valueFromClientX(e.clientX);
    setValue(next, { emit: true, syncInput: true });
    e.preventDefault();
  }

  function handlePointerMove(e) {
    if (!isDragging) return;
    const next = valueFromClientX(e.clientX);
    setValue(next, { emit: true, syncInput: true });
    e.preventDefault();
  }

  function handlePointerUp(e) {
    if (!isDragging) return;
    isDragging = false;
    trackEl.classList.remove('is-dragging');
    try {
      trackEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  }

  // Keyboard support for accessibility & precision adjustment
  function handleKeyDown(e) {
    let delta = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = e.shiftKey ? 10 : 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = e.shiftKey ? -10 : -1;
    else if (e.key === 'PageUp') delta = 10;
    else if (e.key === 'PageDown') delta = -10;
    else if (e.key === 'Home') {
      e.preventDefault();
      setValue(0);
      return;
    } else if (e.key === 'End') {
      e.preventDefault();
      setValue(100);
      return;
    }

    if (delta !== 0) {
      e.preventDefault();
      setValue(value + delta);
    }
  }

  // Numeric input: update smoothly while typing valid numbers; clamp cleanly on blur/Enter
  function handleNumericInput() {
    const raw = inputEl.value.trim();
    if (raw === '') return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = clampGauge(parsed);
    value = clamped;
    renderVisuals(value);
    onChange(value);
  }

  function handleNumericCommit() {
    const raw = inputEl.value.trim();
    const clamped = raw === '' ? value : clampGauge(Number(raw));
    setValue(clamped, { emit: true, syncInput: true });
  }

  trackEl.addEventListener('pointerdown', handlePointerDown);
  trackEl.addEventListener('pointermove', handlePointerMove);
  trackEl.addEventListener('pointerup', handlePointerUp);
  trackEl.addEventListener('pointercancel', handlePointerUp);
  trackEl.addEventListener('keydown', handleKeyDown);

  inputEl.addEventListener('input', handleNumericInput);
  inputEl.addEventListener('change', handleNumericCommit);
  inputEl.addEventListener('blur', handleNumericCommit);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      handleNumericCommit();
      inputEl.blur();
    }
  });

  stepButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const step = Number(btn.dataset.step || 0);
      setValue(value + step, { emit: true, syncInput: true });
    });
  });

  presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = Number(btn.dataset.preset);
      setValue(preset, { emit: true, syncInput: true });
    });
  });

  renderVisuals(value);

  return {
    getValue: () => value,
    setValue
  };
}

(function () {
  class UISplitter {
    constructor(options) {
      const opts = options || {};
      this.container = opts.container;
      this.leftPane = opts.leftPane;
      this.splitter = opts.splitter;
      this.storageKey = opts.storageKey || "";
      this.minLeftPx = Number(opts.minLeftPx || 220);
      this.maxLeftPercent = Number(opts.maxLeftPercent || 60);
      this.draggingClass = opts.draggingClass || "splitter-dragging";
      this.enabled = true;
      this.isDragging = false;

      this._onPointerMove = this._onPointerMove.bind(this);
      this._onPointerUp = this._onPointerUp.bind(this);
      this._onPointerDown = this._onPointerDown.bind(this);
    }

    init() {
      if (!this.container || !this.leftPane || !this.splitter) return;
      this.splitter.addEventListener("pointerdown", this._onPointerDown);
      this.splitter.addEventListener("dragstart", (e) => e.preventDefault());
      this.applyStoredWidth();
    }

    destroy() {
      if (!this.splitter) return;
      this.splitter.removeEventListener("pointerdown", this._onPointerDown);
      this._stopDragging();
    }

    setEnabled(enabled) {
      this.enabled = !!enabled;
      if (this.splitter) this.splitter.classList.toggle("disabled", !this.enabled);
      if (!this.enabled) this._stopDragging();
    }

    applyStoredWidth() {
      if (!this.storageKey) return;
      const raw = localStorage.getItem(this.storageKey);
      const px = Number(raw);
      if (!Number.isFinite(px) || px <= 0) return;
      this._applyLeftWidth(px);
    }

    _persistWidth(px) {
      if (!this.storageKey) return;
      localStorage.setItem(this.storageKey, String(Math.round(px)));
    }

    _getBounds() {
      const rect = this.container.getBoundingClientRect();
      const maxPx = Math.floor((rect.width * this.maxLeftPercent) / 100);
      return {
        min: this.minLeftPx,
        max: Math.max(this.minLeftPx, maxPx),
      };
    }

    _clampLeftWidth(px) {
      const b = this._getBounds();
      return Math.max(b.min, Math.min(b.max, Math.round(px)));
    }

    _applyLeftWidth(px) {
      const w = this._clampLeftWidth(px);
      this.leftPane.style.width = w + "px";
      this.leftPane.style.flex = "0 0 " + w + "px";
      this.leftPane.style.maxWidth = w + "px";
      this._persistWidth(w);
    }

    _onPointerDown(e) {
      if (!this.enabled) return;
      if (e.button !== 0) return;
      e.preventDefault();
      this.isDragging = true;
      document.body.classList.add(this.draggingClass);
      this.splitter.setPointerCapture(e.pointerId);
      globalThis.addEventListener("pointermove", this._onPointerMove);
      globalThis.addEventListener("pointerup", this._onPointerUp);
    }

    _onPointerMove(e) {
      if (!this.isDragging || !this.enabled) return;
      const rect = this.container.getBoundingClientRect();
      const leftPx = e.clientX - rect.left;
      this._applyLeftWidth(leftPx);
    }

    _onPointerUp() {
      this._stopDragging();
    }

    _stopDragging() {
      if (!this.isDragging) return;
      this.isDragging = false;
      document.body.classList.remove(this.draggingClass);
      globalThis.removeEventListener("pointermove", this._onPointerMove);
      globalThis.removeEventListener("pointerup", this._onPointerUp);
    }
  }

  globalThis.UISplitter = UISplitter;
})();

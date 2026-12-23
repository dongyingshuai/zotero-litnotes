/* global Zotero, LitNotes */
// Writing remarks straight in the 备注 column of Zotero's own items list.
// The first click on a row selects it, as everywhere in Zotero; a click on the remark of a row that
// is already selected (so also a double-click) opens the text box.
LitNotes.listEdit = {
	_editors: new Map(), // window -> open editor
	_down: null,

	renderCell(index, data, column, isFirstColumn, doc) {
		let cell = doc.createElement('span');
		cell.className = `cell ${column.className} litnotes-cell`;
		cell.textContent = data;
		if (data) cell.title = '双击修改备注';
		return cell;
	},

	attach(win) {
		if (win._litnotesList) return;
		let on = {
			mousedown: event => this._onMouseDown(win, event),
			mouseup: event => this._onMouseUp(win, event),
			dblclick: event => this._onDoubleClick(event),
			wheel: event => this._leave(win, event),
			resize: event => this._leave(win, event),
		};
		for (let type in on) win.addEventListener(type, on[type], { capture: true, passive: type == 'wheel' });
		win._litnotesList = on;
	},

	async detach(win) {
		let on = win._litnotesList;
		for (let type in on || {}) win.removeEventListener(type, on[type], { capture: true });
		delete win._litnotesList;
		await this._editors.get(win)?.close(true);
	},

	_views(win) {
		let pane = win.ZoteroPane;
		return (pane?.libraryViews ? [...pane.libraryViews].map(v => v.itemsView) : [pane?.itemsView]).filter(Boolean);
	},

	// The row, item and list for a click on the remark column. Goes by position, since before
	// Zotero 10 the cells take no mouse events and the target is the whole row.
	_locate(win, event) {
		let row = event.target.closest?.('.row');
		let index = Number(row?.id.match(/-row-(\d+)$/)?.[1]);
		let box = row?.querySelector('.litnotes-cell')?.getBoundingClientRect();
		if (!box || Number.isNaN(index) || event.clientX < box.left || event.clientX > box.right) return null;
		let root = row.closest('.virtualized-table');
		let view = this._views(win).find(v => root?.id == v.tree?.props?.id && root.contains(row)
			&& (!v.domEl || v.domEl.contains(row)));
		let item = view?.getRow(index)?.ref;
		return this._editable(item) ? { view, index, item, root } : null;
	},

	_editable(item) {
		return item instanceof Zotero.Item && item.isRegularItem() && !item.deleted
			&& !LitNotes.store._isPluginStorage(item)
			&& Zotero.Libraries.get(item.libraryID).editable;
	},

	_onMouseDown(win, event) {
		let editor = this._editors.get(win);
		if (editor) {
			if (event.target == editor.area) return;
			editor.close(true);
		}
		this._down = null;
		if (event.button || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
		let place = this._locate(win, event);
		if (!place) return;
		let { selection } = place.view;
		if (selection.count == 1 && selection.isSelected(place.index)) {
			this._down = { ...place, x: event.clientX, y: event.clientY };
		}
	},

	_onMouseUp(win, event) {
		let down = this._down;
		if (!down || event.button) return;
		if (Math.abs(event.clientX - down.x) + Math.abs(event.clientY - down.y) > 6) {
			this._down = null;
			return;
		}
		// After Zotero has handled the click and put the focus on its list
		win.setTimeout(() => this.open(win, down), 60);
	},

	// A double-click on a paper opens its PDF, but not when it lands on the remark
	_onDoubleClick(event) {
		if (!this._down) return;
		event.stopImmediatePropagation();
		event.preventDefault();
	},

	_leave(win, event) {
		let editor = this._editors.get(win);
		if (editor && event.target != editor.area) editor.close(true);
	},

	open(win, { view, index, item, root }, draft) {
		if (this._editors.has(win)) return;
		if (view.getRow(index)?.ref?.id != item.id) return;
		if (LitNotes.store.isRich(item.id)) {
			LitNotes.ui.openNote(win, item.id);
			return;
		}
		let row = root.querySelector(`[id="${root.id}-row-${index}"]`);
		let cell = row?.querySelector('.litnotes-cell');
		if (!cell) return;
		let doc = win.document;
		// As wide as the cell and as high as the row, whatever Zotero's font size and density
		let { left, width: cellWidth } = cell.getBoundingClientRect();
		let { top, height } = row.getBoundingClientRect();
		let style = win.getComputedStyle(cell);
		let area = doc.createElement('textarea');
		area.className = 'litnotes-list-editor';
		area.value = draft ?? LitNotes.store.get(item.id);
		area.placeholder = '写备注，Enter 保存并写下一篇';
		area.title = 'Shift+Enter 换行，Esc 取消';
		area.rows = 1;
		let width = Math.max(cellWidth, 300);
		let border = 2;
		let lineHeight = Math.round(parseFloat(style.fontSize) * 1.45);
		Object.assign(area.style, {
			left: Math.max(4, Math.min(left, win.innerWidth - width - 4)) + 'px',
			width: width + 'px',
			minHeight: height + 'px',
			fontFamily: style.fontFamily,
			fontSize: style.fontSize,
			lineHeight: lineHeight + 'px',
			// Text starts exactly where the cell's own text does, and one line sits mid-row
			paddingInline: Math.max(0, parseFloat(style.paddingInlineStart) - border) + 'px',
			paddingBlock: Math.max(0, (height - lineHeight) / 2 - border) + 'px',
		});
		doc.documentElement.append(area);
		let fit = () => {
			area.style.height = '0';
			let wanted = Math.max(height, area.scrollHeight + 2 * border);
			// One line exactly fills the row
			if (wanted - height < lineHeight / 2) wanted = height;
			area.style.height = Math.min(wanted, win.innerHeight * 0.4) + 'px';
			area.style.overflowY = wanted > win.innerHeight * 0.4 ? 'auto' : 'hidden';
			// Grow upwards near the bottom of the window
			area.style.top = Math.max(4, Math.min(top, win.innerHeight - area.offsetHeight - 8)) + 'px';
		};

		let editor = {
			area,
			close: async (save) => {
				if (this._editors.get(win) != editor) return;
				this._editors.delete(win);
				let text = area.value;
				area.remove();
				if (save && !await LitNotes.ui.save(win, item.id, text)) {
					// Not saved: put the text back so that it isn't lost
					this.open(win, { view, index, item, root }, text);
				}
			},
		};
		this._editors.set(win, editor);
		area.addEventListener('input', fit);
		area.addEventListener('blur', () => editor.close(true));
		for (let type of ['keypress', 'keyup']) area.addEventListener(type, event => event.stopPropagation());
		area.addEventListener('keydown', (event) => {
			event.stopPropagation();
			// Enter that confirms a Chinese/Japanese input method candidate is not ours
			if (event.isComposing || event.keyCode == 229) return;
			if (event.key == 'Enter' && event.altKey) {
				event.preventDefault();
				area.setRangeText('\n', area.selectionStart, area.selectionEnd, 'end');
				fit();
			}
			else if ((event.key == 'Enter' && !event.shiftKey) || event.key == 'Tab') {
				event.preventDefault();
				editor.close(true);
				this._next(win, view, root, item, event.key == 'Tab' && event.shiftKey ? -1 : 1);
			}
			else if (event.key == 'Escape') {
				event.preventDefault();
				editor.close(false);
				view.tree?.focus();
			}
		});
		area.focus();
		area.setSelectionRange(area.value.length, area.value.length);
		fit();
	},

	_next(win, view, root, from, step) {
		let index = view.getRowIndexByID(from.id);
		if (index === false) return;
		let count = view.rowCount;
		for (let i = index + step; i >= 0 && i < count; i += step) {
			let item = view.getRow(i)?.ref;
			if (!this._editable(item) || LitNotes.store.isRich(item.id)) continue;
			view.selection.select(i);
			view.ensureRowIsVisible?.(i);
			// By ID, since saving the previous remark may shift the rows
			win.setTimeout(() => {
				let now = view.getRowIndexByID(item.id);
				if (now !== false) this.open(win, { view, index: now, item, root });
			}, 150);
			return;
		}
		view.tree?.focus();
	},
};

/* global Zotero, Services, LitNotes, setTimeout, clearTimeout */
// Everything the plugin adds to Zotero's main window
LitNotes.ui = {
	TAB: 'litnotes',
	started: Date.now(),
	_bodies: new Map(),

	init(pluginID) {
		this._column = Zotero.ItemTreeManager.registerColumn({
			dataKey: 'remark',
			label: '备注',
			pluginID,
			enabledTreeIDs: ['main'],
			flex: 2,
			hidden: false,
			zoteroPersist: ['width', 'hidden', 'sortDirection'],
			dataProvider: item => LitNotes.store.get(item.id).replace(/\n+/g, '  '),
			renderCell: (...args) => LitNotes.listEdit.renderCell(...args),
		});
		this._section = Zotero.ItemPaneManager.registerSection({
			paneID: 'litnotes-remark',
			pluginID,
			header: { l10nID: 'litnotes-pane-header', icon: 'chrome://litnotes/content/icon16.svg' },
			sidenav: { l10nID: 'litnotes-pane-sidenav', icon: 'chrome://litnotes/content/icon20.svg' },
			onInit: ({ body }) => this._initPane(body),
			onDestroy: ({ body }) => {
				this._bodies.get(body)?.commit();
				this._bodies.delete(body);
			},
			onItemChange: ({ body, item, setEnabled }) => {
				let pane = this._bodies.get(body);
				if (pane && pane.itemID !== item?.id) pane.commit();
				setEnabled(!!item?.isRegularItem());
			},
			onRender: ({ body, item }) => this._bodies.get(body)?.show(item),
		});
		this._tabObserver = Zotero.Notifier.registerObserver(
			{ notify: event => event == 'select' && this._updateLayout() }, ['tab'], 'litnotes-tab'
		);
		this._offChange = LitNotes.store.onChange(() => {
			for (let pane of this._bodies.values()) pane.refresh();
		});
	},

	// Zotero leaves the right-hand pane of a PDF tab open when a plugin's tab is selected next.
	// Hide it by style only, so that Zotero's own state is untouched and PDF tabs look as before.
	_updateLayout() {
		for (let win of Zotero.getMainWindows()) {
			win.document.documentElement.toggleAttribute(
				'litnotes-tab', win.Zotero_Tabs?.selectedType == this.TAB
			);
		}
	},

	async destroy() {
		Zotero.Notifier.unregisterObserver(this._tabObserver);
		this._offChange?.();
		await Promise.all([...this._bodies.values()].map(pane => pane.commit()));
		for (let win of Zotero.getMainWindows()) await this.removeFromWindow(win);
		if (this._column) Zotero.ItemTreeManager.unregisterColumn(this._column);
		if (this._section) Zotero.ItemPaneManager.unregisterSection(this._section);
	},

	// Remark box in the right-hand item pane, also shown next to an open PDF
	_initPane(body) {
		let doc = body.ownerDocument;
		let area = doc.createElement('textarea');
		area.placeholder = '写点什么，方便以后一眼想起这篇文章…';
		area.style.cssText = 'display:block;box-sizing:border-box;width:100%;min-height:4.5em;resize:none;'
			+ 'overflow:hidden;font:inherit;line-height:1.5;padding:6px 8px;border-radius:5px;color:inherit;'
			+ 'border:1px solid color-mix(in srgb, currentColor 18%, transparent);background:transparent;';
		let link = doc.createElement('button');
		link.textContent = '这条备注带格式，点这里在 Zotero 笔记里编辑';
		link.style.cssText = 'margin:6px 0 0;padding:0;border:0;background:none;font:inherit;'
			+ 'text-decoration:underline;color:inherit;opacity:.65;cursor:pointer;';
		body.append(area, link);

		let timer, dirty = false;
		let fit = () => {
			area.style.height = 'auto';
			area.style.height = area.scrollHeight + 2 + 'px';
		};
		let pane = {
			itemID: null,
			commit: async () => {
				clearTimeout(timer);
				if (!dirty) return;
				dirty = false;
				await this.save(doc.defaultView, pane.itemID, area.value);
			},
			show: (item) => {
				if (item.id !== pane.itemID) {
					pane.commit();
					pane.itemID = item.id;
				}
				pane.refresh();
			},
			refresh: () => {
				if (!pane.itemID || dirty) return;
				let item = Zotero.Items.get(pane.itemID);
				let rich = LitNotes.store.isRich(pane.itemID);
				let text = LitNotes.store.get(pane.itemID);
				area.readOnly = rich || !item || !Zotero.Libraries.get(item.libraryID).editable;
				link.hidden = !rich;
				link.style.display = rich ? '' : 'none';
				if (area.value.trimEnd() !== text || !text) {
					if (area.value !== text) area.value = text;
				}
				fit();
			},
		};
		area.addEventListener('input', () => {
			dirty = true;
			fit();
			clearTimeout(timer);
			timer = setTimeout(pane.commit, 1500);
		});
		area.addEventListener('blur', pane.commit);
		// Keep Zotero's single-key shortcuts away from the text box
		area.addEventListener('keydown', event => event.stopPropagation());
		area.addEventListener('keypress', event => event.stopPropagation());
		link.addEventListener('click', () => this.openNote(doc.defaultView, pane.itemID));
		this._bodies.set(body, pane);
	},

	async save(win, itemID, text) {
		try {
			await LitNotes.store.save(itemID, text);
			return true;
		}
		catch (e) {
			Zotero.logError(e);
			Services.prompt.alert(win, '备注没有保存', e.message || String(e));
			return false;
		}
	},

	openNote(win, itemID) {
		let id = LitNotes.store.noteID(itemID);
		let pane = this._mainWindow(win).ZoteroPane;
		if (!id) return;
		if (pane.openNote) pane.openNote(id);
		else pane.selectItem(id); // Zotero 7: show it in the item pane, where it can be edited
	},

	// The window that holds the table's frame, or the main window itself
	_mainWindow(win) {
		return win.ZoteroPane ? win : win.parent;
	},

	addToWindow(win) {
		let doc = win.document;
		win.MozXULElement.insertFTLIfNeeded('litnotes.ftl');
		if (!doc.getElementById('litnotes-menuitem')) {
			let item = doc.createXULElement('menuitem');
			item.id = 'litnotes-menuitem';
			item.setAttribute('label', '文献备注表');
			item.addEventListener('command', () => this.open(win));
			doc.getElementById('menu_ToolsPopup')?.append(item);
		}
		if (!doc.getElementById('litnotes-style')) {
			let style = doc.createElement('style');
			style.id = 'litnotes-style';
			style.textContent = ['#zotero-context-pane', '#zotero-context-splitter', '#zotero-context-splitter-stacked']
				.map(id => `:root[litnotes-tab] ${id}`).join(',') + '{display:none !important}'
				+ '.litnotes-cell{cursor:text}'
				+ '.row:hover .litnotes-cell:empty::after{content:"双击写备注";opacity:.45}'
				+ '.litnotes-list-editor{position:fixed;z-index:1000;box-sizing:border-box;margin:0;'
				+ 'resize:none;color:FieldText;background:Field;border:2px solid #4072e5;'
				+ 'border-radius:4px;outline:none;box-shadow:0 4px 16px rgba(0,0,0,.2)}'
				+ '.litnotes-list-editor::placeholder{white-space:nowrap;overflow:hidden;opacity:.55}';
			doc.documentElement.append(style);
		}
		this._patchTabsMenu(win);
		LitNotes.listEdit.attach(win);
		let views = win.ZoteroPane?.libraryViews;
		if (views) {
			for (let view of views) this.addToolbarButton(win, view);
		}
		else {
			this.addToolbarButton(win);
		}
	},

	// Zotero's list of open tabs expects every tab to belong to an item, and stops at the first one
	// that doesn't, hiding all tabs after it. While that list is being built (synchronously),
	// give it an icon for our tab.
	_patchTabsMenu(win) {
		let owner, name;
		if (win.Zotero_Tabs?.tabsMenuPanel?.refreshList) {
			owner = win.Zotero_Tabs.tabsMenuPanel; // Zotero 8+
			name = 'refreshList';
		}
		else {
			owner = win.Zotero_Tabs;
			name = 'refreshTabsMenuList'; // Zotero 7
		}
		let original = owner?.[name];
		if (typeof original != 'function' || original.litnotes) return;
		let wasOwn = Object.hasOwn(owner, name);
		let hasTab = () => this._findTab(win);
		let patched = function (...args) {
			if (!hasTab()) return original.apply(this, args);
			let ownGet = Object.getOwnPropertyDescriptor(Zotero.Items, 'get');
			let get = Zotero.Items.get;
			Zotero.Items.get = function (id) {
				return id === undefined ? { getItemTypeIconName: () => 'note' } : get.apply(this, arguments);
			};
			try {
				return original.apply(this, args);
			}
			finally {
				if (ownGet) Object.defineProperty(Zotero.Items, 'get', ownGet);
				else delete Zotero.Items.get;
			}
		};
		patched.litnotes = () => {
			if (wasOwn) owner[name] = original;
			else delete owner[name];
		};
		owner[name] = patched;
	},

	_unpatchTabsMenu(win) {
		win.Zotero_Tabs?.tabsMenuPanel?.refreshList?.litnotes?.();
		win.Zotero_Tabs?.refreshTabsMenuList?.litnotes?.();
	},

	addToolbarButton(win, libraryView) {
		let doc = win.document;
		let anchor = libraryView?.getElement
			? libraryView.getElement('zotero-tb-note-add')
			: doc.getElementById('zotero-tb-note-add');
		if (!anchor || anchor.parentNode.querySelector('.litnotes-button')) return;
		let button = doc.createXULElement('toolbarbutton');
		button.className = 'zotero-tb-button litnotes-button';
		button.setAttribute('tooltiptext', '文献备注表');
		button.setAttribute('tabindex', '-1');
		button.style.cssText = 'list-style-image:url("chrome://litnotes/content/icon20.svg");'
			+ '-moz-context-properties:fill,fill-opacity;fill:var(--fill-secondary, currentColor);';
		button.addEventListener('command', () => this.open(win));
		anchor.after(button);
	},

	async removeFromWindow(win) {
		let doc = win.document;
		let listEdit = LitNotes.listEdit.detach(win); // first, as the window may be closing
		for (let [body, pane] of this._bodies) {
			if (body.ownerDocument == doc) pane.commit();
		}
		let tab = this._findTab(win);
		if (tab) {
			await this._frame(win)?.contentWindow?.LitTable?.commit();
			win.Zotero_Tabs.close(tab.id);
		}
		await listEdit;
		this._unpatchTabsMenu(win);
		doc.documentElement.removeAttribute('litnotes-tab');
		doc.getElementById('litnotes-style')?.remove();
		doc.getElementById('litnotes-menuitem')?.remove();
		for (let el of doc.querySelectorAll('.litnotes-button')) el.remove();
		doc.querySelector('[href="litnotes.ftl"]')?.remove();
	},

	_findTab(win) {
		return win.Zotero_Tabs?._tabs.find(tab => tab.type == this.TAB);
	},

	_frame(win) {
		return win.document.getElementById('litnotes-frame');
	},

	open(win) {
		let tab = this._findTab(win);
		if (tab) {
			win.Zotero_Tabs.select(tab.id);
			return;
		}
		let { container } = win.Zotero_Tabs.add({
			type: this.TAB,
			title: '文献备注表',
			data: { icon: 'note' },
			select: true,
			onClose: () => {
				this._frame(win)?.contentWindow?.LitTable?.commit();
			},
		});
		let frame = win.document.createElement('iframe');
		frame.id = 'litnotes-frame';
		frame.style.cssText = 'flex:1;border:0;width:100%;height:100%;min-width:0;min-height:0;';
		frame.src = 'chrome://litnotes/content/table.xhtml?' + this.started;
		container.append(frame);
	},

	// Called from the table
	async openFile(win, itemID) {
		await this._mainWindow(win).ZoteroPane.viewItems([await Zotero.Items.getAsync(itemID)]);
	},

	showInLibrary(win, itemID) {
		let main = this._mainWindow(win);
		main.ZoteroPane.selectItem(itemID);
	},
};

/* global Zotero, DOMParser, setTimeout, clearTimeout */
// Remarks are stored as ordinary Zotero child notes carrying TAG, so they sync, are searchable,
// and are still there if this plugin is removed.
var LitNotes = { TAG: '文献备注' };

LitNotes.store = {
	_map: new Map(), // parent item ID -> { ids, text, rich }
	_listeners: new Set(),
	_queues: new Map(),

	async init() {
		await this._reload();
		this._observer = Zotero.Notifier.registerObserver(
			{ notify: (event, type) => this._onNotify(event, type) },
			['item', 'item-tag', 'collection', 'collection-item', 'group'],
			'litnotes'
		);
	},

	destroy() {
		Zotero.Notifier.unregisterObserver(this._observer);
		clearTimeout(this._timer);
		this._listeners.clear();
	},

	_onNotify(event, type) {
		if (event == 'refresh' || event == 'redraw') return;
		clearTimeout(this._timer);
		this._timer = setTimeout(async () => {
			try {
				await this._reload();
				this._emit();
			}
			catch (e) {
				Zotero.logError(e);
			}
		}, 250);
	},

	onChange(fn) {
		this._listeners.add(fn);
		return () => this._listeners.delete(fn);
	},

	_emit() {
		for (let fn of [...this._listeners]) {
			try {
				fn();
			}
			catch (e) {
				// A listener whose window is gone
				this._listeners.delete(fn);
				Zotero.logError(e);
			}
		}
	},

	async _reload() {
		let rows = await Zotero.DB.queryAsync(
			'SELECT N.itemID AS id, N.parentItemID AS pid, N.note AS note FROM itemNotes N '
			+ 'JOIN itemTags IT ON IT.itemID = N.itemID JOIN tags T ON T.tagID = IT.tagID '
			+ 'WHERE T.name = ? AND N.parentItemID IS NOT NULL '
			+ 'AND N.itemID NOT IN (SELECT itemID FROM deletedItems) ORDER BY N.itemID',
			[LitNotes.TAG]
		);
		let map = new Map();
		for (let row of rows || []) {
			let { text, rich } = this.parse(row.note || '');
			let entry = map.get(row.pid);
			if (entry) {
				// Two remarks on one item, e.g. after merging duplicates
				entry.ids.push(row.id);
				entry.text = [entry.text, text].filter(Boolean).join('\n');
				entry.rich = entry.rich || rich;
			}
			else {
				map.set(row.pid, { ids: [row.id], text, rich });
			}
		}
		let changed = [];
		for (let id of new Set([...map.keys(), ...this._map.keys()])) {
			if (map.get(id)?.text !== this._map.get(id)?.text) changed.push(id);
		}
		this._map = map;
		if (changed.length) this._redrawItemLists(changed);
	},

	// Update the 备注 column in Zotero's own items lists
	_redrawItemLists(ids) {
		let handled = false;
		for (let win of Zotero.getMainWindows()) {
			let view = win.ZoteroPane?.itemsView;
			// Up to Zotero 10, a 'refresh' of the selected item also re-renders the item pane,
			// which would interrupt typing there, so invalidate just the rows
			if (!view?._rowCache || !view._rowMap || !view.tree) continue;
			handled = true;
			for (let id of ids) {
				delete view._rowCache[id];
				if (view._rowMap[id] !== undefined) view.tree.invalidateRow(view._rowMap[id]);
			}
		}
		if (!handled) Zotero.Notifier.trigger('refresh', 'item', ids, {}, true);
	},

	get(itemID) {
		return this._map.get(itemID)?.text || '';
	},

	isRich(itemID) {
		return !!this._map.get(itemID)?.rich;
	},

	noteID(itemID) {
		return this._map.get(itemID)?.ids[0];
	},

	// Wait for saves that are under way, e.g. when Zotero is quitting
	async flush() {
		await Promise.allSettled([...this._queues.values()]);
	},

	// Saves for one item run one after another, so that quick edits can't create two notes
	save(itemID, text) {
		let prev = this._queues.get(itemID) || Promise.resolve();
		let next = prev.catch(() => {}).then(() => this._save(itemID, text));
		this._queues.set(itemID, next);
		return next;
	},

	async _save(itemID, text) {
		text = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
		if (text === this.get(itemID)) return;
		let entry = this._map.get(itemID);
		if (entry?.rich) return;
		let item = await Zotero.Items.getAsync(itemID);
		if (!item) return;
		if (!Zotero.Libraries.get(item.libraryID).editable) {
			throw new Error('这个文库是只读的，不能写备注');
		}
		let note;
		if (entry) {
			let [keep, ...extra] = await Zotero.Items.getAsync(entry.ids);
			note = keep;
			if (text) {
				note.setNote(this.toHTML(text));
			}
			else {
				note.deleted = true; // goes to the trash, so it can be restored
			}
			await note.saveTx();
			for (let other of extra) {
				other.deleted = true;
				await other.saveTx();
			}
		}
		else {
			note = new Zotero.Item('note');
			note.libraryID = item.libraryID;
			note.parentID = item.id;
			note.setNote(this.toHTML(text));
			note.addTag(LitNotes.TAG);
			await note.saveTx();
		}
		await this._reload();
		this._emit();
	},

	toHTML(text) {
		return text.split('\n')
			.map(line => '<p>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>')
			.join('');
	},

	parse(html) {
		let body = new DOMParser().parseFromString(html, 'text/html').body;
		// Formatting that a plain-text cell would lose: such remarks are edited in Zotero's own editor
		let rich = [...body.querySelectorAll('*')].some(el => !['DIV', 'P', 'BR'].includes(el.tagName));
		let lines = [];
		let blocks = 'div,p,ul,ol,li,table,tbody,tr,blockquote,pre,h1,h2,h3,h4,h5,h6,hr';
		let inline = (node) => {
			if (node.nodeType == 3) return node.nodeValue.replace(/\n/g, ' ');
			if (node.nodeName == 'BR') return '\n';
			return [...node.childNodes].map(inline).join('');
		};
		let walk = (el) => {
			let run = '';
			let flush = () => {
				if (run.trim()) lines.push(run);
				run = '';
			};
			for (let node of el.childNodes) {
				if (node.nodeType == 1 && node.matches(blocks)) {
					flush();
					if (node.querySelector(blocks)) walk(node);
					else lines.push(inline(node).replace(/^\n$/, ''));
				}
				else {
					run += inline(node);
				}
			}
			flush();
		};
		walk(body);
		return { text: lines.join('\n').replace(/\u00a0/g, ' ').replace(/\s+$/, ''), rich };
	},

	libraries() {
		return Zotero.Libraries.getAll()
			.filter(lib => lib.libraryType != 'feed')
			.map(lib => ({ id: lib.libraryID, name: lib.name, editable: lib.editable }));
	},

	collections(libraryID) {
		let out = [];
		let add = (list, level) => {
			list = list.filter(c => !c.deleted);
			list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
			for (let c of list) {
				out.push({ id: c.id, name: c.name, level, parentID: c.parentID || null });
				add(Zotero.Collections.getByParent(c.id), level + 1);
			}
		};
		add(Zotero.Collections.getByLibrary(libraryID), 0);
		return out;
	},

	// Ethereal Style keeps its reading progress in a software item called "Addon Item". It isn't a
	// paper, so leave it out of the table (the item itself must stay, or that data is lost).
	_isPluginStorage(item) {
		return item.itemType == 'computerProgram' && item.getField('title').trim() == 'Addon Item';
	},

	async rows(libraryID) {
		await Zotero.Libraries.get(libraryID).waitForDataLoad('item');
		let items = (await Zotero.Items.getAll(libraryID, true, false))
			.filter(item => item.isRegularItem() && !this._isPluginStorage(item));
		return items.map((item) => {
			let field = (name) => {
				try {
					return item.getField(name, false, true) || '';
				}
				catch {
					return '';
				}
			};
			return {
				id: item.id,
				title: item.getDisplayTitle() || '（无标题）',
				author: item.getField('firstCreator') || '',
				year: (item.getField('date', true) || '').substr(0, 4).replace(/^0000$/, ''),
				journal: field('publicationTitle') || field('repository') || field('publisher') || '',
				added: item.dateAdded,
				cats: item.getCollections(),
				file: item.getAttachments().some(id => Zotero.Items.get(id)?.isFileAttachment()),
				note: this.get(item.id),
				rich: this.isRich(item.id),
			};
		});
	},

	// Folders are Zotero collections. Put items into one (addID) and take them out of others.
	async moveItems(itemIDs, addID, removeIDs = []) {
		let items = await Zotero.Items.getAsync(itemIDs);
		await Zotero.DB.executeTransaction(async () => {
			for (let item of items) {
				let changed = false;
				if (addID && !item.inCollection(addID)) {
					item.addToCollection(addID);
					changed = true;
				}
				for (let id of removeIDs) {
					if (id == addID || !item.inCollection(id)) continue;
					item.removeFromCollection(id);
					changed = true;
				}
				if (changed) await item.save({ skipDateModifiedUpdate: true });
			}
		});
	},

	async createFolder(libraryID, name, parentID) {
		let collection = new Zotero.Collection();
		collection.libraryID = libraryID;
		collection.name = name;
		if (parentID) collection.parentID = parentID;
		return collection.saveTx({ skipSelect: true }); // don't switch Zotero's own list to it
	},

	async renameFolder(id, name) {
		let collection = Zotero.Collections.get(id);
		collection.name = name;
		await collection.saveTx();
	},

	async moveFolder(id, parentID) {
		let collection = Zotero.Collections.get(id);
		collection.parentID = parentID || false;
		await collection.saveTx();
	},

	// To Zotero's trash together with its subfolders. The papers inside stay in the library.
	async trashFolder(id) {
		let collection = Zotero.Collections.get(id);
		collection.deleted = true;
		await collection.saveTx();
	},
};

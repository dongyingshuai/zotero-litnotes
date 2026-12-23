/* The table shown in the 文献备注表 tab. Runs in a frame inside Zotero's main window. */
const { Zotero, Services } = window.parent;
const { store, ui } = Zotero.LitNotes;
const PREF = 'extensions.litnotes.view';
const CHUNK = 120;

const COLS = [
	{ key: 'num', label: '', width: 44, fixed: true },
	{ key: 'title', label: '标题', width: 300 },
	{ key: 'note', label: '备注', width: 200, grow: true },
	{ key: 'cat', label: '文件夹', width: 130 },
	{ key: 'author', label: '作者', width: 110 },
	{ key: 'year', label: '年份', width: 60 },
	{ key: 'journal', label: '期刊', width: 140 },
];

const $ = id => document.getElementById(id);
// Zotero caches stylesheets by address, so give each plugin start its own; otherwise an updated
// plugin would show with the previous version's styles
$('css').href = 'chrome://litnotes/content/table.css?' + ui.started;
const collator = new Intl.Collator('zh-CN', { numeric: true });

let view = { widths: {}, sort: 'added', desc: true, library: null, folder: null, closed: [] };
let rows = [], byID = new Map(), cats = [], catByID = new Map(), editable = true;
let filter = 'all'; // 'all' | 'uncategorized' | 'unwritten' | collection ID
let shown = [], limit = CHUNK, elements = new Map();
let picked = new Set(), anchorID = null;
let editing = null; // { id, area, original, timer }
let naming = null; // { id } while renaming a folder, { parentID } while naming a new one
let drag = null; // { items: [ids] } or { folder: id }

function el(tag, className, text) {
	let node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function saveView() {
	Zotero.Prefs.set(PREF, JSON.stringify(view), true);
}

// ---------------------------------------------------------------- data

async function load() {
	let libraries = store.libraries();
	if (!libraries.some(lib => lib.id == view.library)) view.library = Zotero.Libraries.userLibraryID;
	editable = libraries.find(lib => lib.id == view.library).editable;
	$('library').hidden = libraries.length < 2;
	$('library').replaceChildren(...libraries.map((lib) => {
		let option = el('option', '', lib.name);
		option.value = lib.id;
		option.selected = lib.id == view.library;
		return option;
	}));
	$('new-cat').hidden = !editable;

	cats = store.collections(view.library);
	catByID = new Map(cats.map(c => [c.id, c]));
	rows = await store.rows(view.library);
	byID = new Map(rows.map(r => [r.id, r]));
	for (let row of rows) {
		row.cats = row.cats.filter(id => catByID.has(id));
		row.cat = cats.filter(c => row.cats.includes(c.id)).map(c => c.name).join('、');
	}
	if (typeof filter == 'number' && !catByID.has(filter)) filter = 'all';
	view.closed = view.closed.filter(id => catByID.has(id));
	for (let id of picked) if (!byID.has(id)) picked.delete(id);
	renderSide();
	refresh();
}

// A category includes everything in its subcategories
function family(id) {
	let ids = new Set([id]);
	for (let c of cats) if (ids.has(c.parentID)) ids.add(c.id);
	return ids;
}

function inFilter(row, f, fam) {
	if (f == 'all') return true;
	if (f == 'uncategorized') return !row.cats.length;
	if (f == 'unwritten') return !row.note;
	return row.cats.some(id => fam.has(id));
}

function refresh() {
	let words = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
	let fam = typeof filter == 'number' ? family(filter) : null;
	let wasShown = new Set(shown.map(r => r.id));
	shown = rows.filter((row) => {
		// While going through the unwritten ones, the row being written stays put
		if (editing?.id == row.id && wasShown.has(row.id)) return true;
		if (!inFilter(row, filter, fam)) return false;
		if (!words.length) return true;
		let text = [row.title, row.note, row.author, row.journal, row.year, row.cat].join(' ').toLowerCase();
		return words.every(word => text.includes(word));
	});
	let { sort, desc } = view;
	let sign = desc ? -1 : 1;
	shown.sort((a, b) => {
		let x = a[sort] || '', y = b[sort] || '';
		// Blank cells always go last
		if (!x != !y) return x ? -1 : 1;
		return sign * (collator.compare(x, y) || a.id - b.id);
	});
	renderRows();
	let written = shown.filter(r => r.note).length;
	let where = catByID.has(filter) ? catByID.get(filter).name + '：' : '';
	$('count').textContent = `${where}${shown.length} 篇，${written} 篇有备注`;
	$('empty').hidden = shown.length > 0;
	$('empty').textContent = !rows.length
		? '这个文库里还没有文献，先在 Zotero 里添加几篇'
		: catByID.has(filter) && !words.length
			? '这个文件夹是空的，把「全部文献」里的文献拖到左边的文件夹上就能放进来'
			: '没有符合的文献';
	renderPicked();
}

// ---------------------------------------------------------------- sidebar

function setFilter(f) {
	filter = f;
	view.folder = typeof f == 'number' ? f : null;
	saveView();
	picked.clear();
	limit = CHUNK;
	$('scroll').scrollTop = 0;
	renderSide();
	refresh();
}

function renderSide() {
	// A folder name is being typed; the list catches up afterwards
	if (naming?.input) return;
	let count = f => rows.filter(row => inFilter(row, f, typeof f == 'number' ? family(f) : null)).length;
	let item = (f, name) => {
		let button = el('button', 'side-item' + (filter == f ? ' on' : ''));
		button.append(el('span', 'name', name), el('span', 'n', count(f)));
		button.addEventListener('click', () => setFilter(f));
		return button;
	};
	$('views').replaceChildren(
		item('all', '全部文献'),
		item('unwritten', '还没写备注'),
		item('uncategorized', '还没放进文件夹'),
	);

	let nodes = [];
	let add = (parentID, level) => {
		for (let c of cats.filter(cat => cat.parentID == parentID)) {
			nodes.push(naming?.id == c.id ? nameField(level, c.name) : folderNode(c, level, count(c.id)));
			if (!view.closed.includes(c.id)) add(c.id, level + 1);
		}
		if (naming && !naming.id && naming.parentID == parentID) nodes.push(nameField(level, ''));
	};
	add(null, 0);
	$('cats').replaceChildren(...nodes);
	if (naming) {
		naming.input = $('cats').querySelector('input');
		naming.input.focus();
		naming.input.select();
	}
}

function indent(node, level) {
	node.style.paddingInlineStart = 4 + level * 16 + 'px';
}

function folderNode(c, level, n) {
	let node = el('div', 'side-item folder' + (filter == c.id ? ' on' : ''));
	indent(node, level);
	node.tabIndex = 0;
	node.title = c.name;
	node.dataset.id = c.id;
	node.setAttribute('role', 'treeitem');
	let parent = cats.some(cat => cat.parentID == c.id);
	let open = !view.closed.includes(c.id);
	let twisty = el('button', 'twisty' + (parent ? '' : ' none') + (open ? ' open' : ''));
	twisty.tabIndex = -1;
	twisty.setAttribute('aria-label', open ? '收起' : '展开');
	if (parent) node.setAttribute('aria-expanded', open);
	twisty.addEventListener('click', (event) => {
		event.stopPropagation();
		toggleFolder(c.id);
	});
	node.append(twisty, el('span', 'icon'), el('span', 'name', c.name), el('span', 'n', n));
	if (editable) {
		let more = el('button', 'more', '⋯');
		more.title = '新建子文件夹、重命名、删除';
		more.addEventListener('click', (event) => {
			event.stopPropagation();
			let box = more.getBoundingClientRect();
			openMenu(box.left, box.bottom + 2, folderMenu(c));
		});
		node.append(more);
		node.draggable = true;
		node.addEventListener('dragstart', event => startDrag(event, { folder: c.id }, c.name));
		dropTarget(node, c.id);
	}
	node.addEventListener('click', () => setFilter(c.id));
	node.addEventListener('dblclick', () => parent && toggleFolder(c.id));
	node.addEventListener('contextmenu', (event) => {
		event.preventDefault();
		if (editable) openMenu(event.clientX, event.clientY, folderMenu(c));
	});
	node.addEventListener('keydown', (event) => {
		if (event.target != node) return;
		if (event.key == 'Enter' || event.key == ' ') setFilter(c.id);
		else if (event.key == 'F2' && editable) startNaming({ id: c.id });
		else if (event.key == 'ArrowRight' && parent && !open) toggleFolder(c.id);
		else if (event.key == 'ArrowLeft' && parent && open) toggleFolder(c.id);
		else return;
		event.preventDefault();
		$('cats').querySelector(`[data-id="${c.id}"]`)?.focus();
	});
	return node;
}

function toggleFolder(id, open = view.closed.includes(id)) {
	view.closed = view.closed.filter(x => x != id);
	if (!open) view.closed.push(id);
	saveView();
	renderSide();
}

function folderMenu(c) {
	return [
		['新建子文件夹', () => startNaming({ parentID: c.id })],
		['重命名', () => startNaming({ id: c.id })],
		null,
		['删除文件夹', () => deleteFolder(c)],
	];
}

function startNaming(what) {
	naming = { parentID: null, ...what };
	if (naming.parentID) view.closed = view.closed.filter(id => id != naming.parentID);
	renderSide();
}

function nameField(level, name) {
	let node = el('div', 'side-item folder');
	indent(node, level);
	let input = el('input');
	input.value = name;
	input.placeholder = '文件夹名字';
	input.spellcheck = false;
	input.addEventListener('keydown', (event) => {
		event.stopPropagation();
		if (event.isComposing || event.keyCode == 229) return;
		if (event.key == 'Enter') finishNaming(true);
		else if (event.key == 'Escape') finishNaming(false);
	});
	input.addEventListener('blur', () => finishNaming(true));
	node.append(el('span', 'twisty none'), el('span', 'icon'), input);
	return node;
}

async function finishNaming(save) {
	if (!naming?.input) return;
	let { id, parentID, input } = naming;
	naming = null;
	let name = input.value.trim();
	if (save && name && name != catByID.get(id)?.name) {
		await attempt(() => (id
			? store.renameFolder(id, name)
			: store.createFolder(view.library, name, parentID)));
		await load();
	}
	else {
		renderSide();
	}
}

async function deleteFolder(c) {
	let sub = family(c.id).size - 1;
	let { BUTTON_POS_0, BUTTON_POS_1, BUTTON_TITLE_IS_STRING } = Services.prompt;
	let choice = Services.prompt.confirmEx(window, '删除文件夹',
		`删除「${c.name}」${sub ? `和它里面的 ${sub} 个子文件夹` : ''}？\n\n`
		+ '里面的文献和备注不会删除，仍在「全部文献」里。文件夹可以在 Zotero 的回收站里恢复。',
		(BUTTON_POS_0 + BUTTON_POS_1) * BUTTON_TITLE_IS_STRING, '删除', '取消', null, null, {});
	if (choice != 0) return;
	await attempt(() => store.trashFolder(c.id));
	await load();
}

// ---------------------------------------------------------------- drag and drop

const IDLE_HINT = '点备注格直接写，自动保存。把文献拖到左边的文件夹里就能归类';

function startDrag(event, what, label) {
	drag = what;
	$('drag-label').textContent = label;
	event.dataTransfer.effectAllowed = 'copyMove';
	event.dataTransfer.setData('text/x-litnotes', '1');
	event.dataTransfer.setDragImage($('drag-label'), -10, -6);
	event.stopPropagation();
}

function endDrag() {
	drag = null;
	for (let node of document.querySelectorAll('.drop')) node.classList.remove('drop');
	$('hint').textContent = IDLE_HINT;
}

// In a folder's own view, dropping elsewhere moves the papers, as in Finder or Explorer.
// From 全部文献 and the like there is no folder to move them out of.
function isMove(event) {
	return typeof filter == 'number' && !(Zotero.isMac ? event.altKey : event.ctrlKey);
}

function dropTarget(node, id) {
	let timer;
	let allowed = () => drag && (drag.items ? id : drag.folder != id && !family(drag.folder).has(id));
	node.addEventListener('dragover', (event) => {
		if (!allowed()) return;
		event.preventDefault();
		event.stopPropagation();
		node.classList.add('drop');
		let name = id ? `「${catByID.get(id).name}」` : '最外层';
		let move = !drag.items || isMove(event);
		event.dataTransfer.dropEffect = move ? 'move' : 'copy';
		$('hint').textContent = (move ? '移到' : '放进') + name
			+ (drag.items && move ? `　（按住 ${Zotero.isMac ? 'Option' : 'Ctrl'} 则两个文件夹都保留）` : '');
		// Rest on a closed folder to open it
		if (id && view.closed.includes(id)) timer ??= setTimeout(() => drag && toggleFolder(id, true), 700);
	});
	node.addEventListener('dragleave', (event) => {
		if (node.contains(event.relatedTarget)) return;
		clearTimeout(timer);
		timer = null;
		node.classList.remove('drop');
	});
	node.addEventListener('drop', async (event) => {
		clearTimeout(timer);
		if (!allowed()) return;
		event.preventDefault();
		event.stopPropagation();
		let { items, folder } = drag;
		let remove = items && isMove(event) ? [...family(filter)] : [];
		endDrag();
		if (items) {
			await attempt(() => store.moveItems(items, id, remove));
			picked.clear();
		}
		else {
			if (id) view.closed = view.closed.filter(x => x != id);
			await attempt(() => store.moveFolder(folder, id));
		}
		await load();
	});
}

// ---------------------------------------------------------------- menus

function openMenu(x, y, entries) {
	let menu = $('menu');
	menu.replaceChildren(...entries.map((entry) => {
		if (!entry) return el('hr');
		let button = el('button', '', entry[0]);
		button.setAttribute('role', 'menuitem');
		button.addEventListener('click', () => {
			closeMenu();
			// Let the menu disappear first, since a confirmation dialog blocks repainting
			setTimeout(entry[1], 30);
		});
		return button;
	}));
	menu.hidden = false;
	menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + 'px';
	menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
}

function closeMenu() {
	$('menu').hidden = true;
}

function rowMenu(row, x, y) {
	let ids = picked.has(row.id) ? [...picked] : [row.id];
	let entries = [];
	if (ids.length == 1) {
		if (row.file) entries.push(['打开全文', () => ui.openFile(window, row.id)]);
		entries.push(['在文库中定位', () => ui.showInLibrary(window, row.id)]);
	}
	if (editable) {
		if (entries.length) entries.push(null);
		entries.push(['放进文件夹…', () => openPop({ left: x, top: y, bottom: y }, ids)]);
		if (catByID.has(filter)) {
			entries.push([`从「${catByID.get(filter).name}」移出`, async () => {
				await attempt(() => store.moveItems(ids, null, [...family(filter)]));
				await load();
			}]);
		}
	}
	if (entries.length) openMenu(x, y, entries);
}

// ---------------------------------------------------------------- table

function applyWidths() {
	let cols = COLS.map((col) => {
		let width = (!col.grow && view.widths[col.key]) || col.width;
		// 备注 takes whatever space the other columns leave
		return col.grow ? `minmax(${width}px, 1fr)` : width + 'px';
	});
	$('scroll').style.setProperty('--cols', cols.join(' '));
}

function renderHead() {
	$('head').replaceChildren(...COLS.map((col) => {
		let cell = el('div', '', col.label);
		if (col.fixed) return cell;
		cell.classList.add('sortable');
		if (view.sort == col.key) cell.textContent += view.desc ? ' ↓' : ' ↑';
		cell.title = '点击排序';
		cell.addEventListener('click', () => {
			// ascending -> descending -> back to newest first
			if (view.sort != col.key) Object.assign(view, { sort: col.key, desc: false });
			else if (!view.desc) view.desc = true;
			else Object.assign(view, { sort: 'added', desc: true });
			saveView();
			renderHead();
			refresh();
		});
		if (col.grow) return cell;
		let grip = el('span', 'grip');
		grip.title = '';
		grip.addEventListener('click', event => event.stopPropagation());
		grip.addEventListener('pointerdown', (event) => {
			event.preventDefault();
			grip.setPointerCapture(event.pointerId);
			let from = event.clientX, width = cell.getBoundingClientRect().width;
			let move = (e) => {
				view.widths[col.key] = Math.max(50, Math.round(width + e.clientX - from));
				applyWidths();
			};
			grip.addEventListener('pointermove', move);
			grip.addEventListener('lostpointercapture', () => {
				grip.removeEventListener('pointermove', move);
				saveView();
			}, { once: true });
		});
		cell.append(grip);
		return cell;
	}));
}

function signature(row) {
	return JSON.stringify([row.title, row.author, row.year, row.journal, row.cat, row.note, row.rich, row.file, editable]);
}

function buildRow(row) {
	let node = el('div', 'row');
	node.dataset.id = row.id;
	let num = el('div', 'cell num');
	num.title = '点击选中，可多选后一起拖进文件夹';

	let title = el('div', 'cell title');
	let text = el('div', 't', row.title);
	text.title = row.title + (row.file ? '\n（点击打开全文）' : '\n（没有全文，点击在文库中定位）');
	text.addEventListener('click', () => (row.file ? ui.openFile : ui.showInLibrary).call(ui, window, row.id));
	title.append(text);
	if (row.file) {
		let open = el('button', 'open');
		open.title = '打开全文';
		open.setAttribute('aria-label', '打开全文');
		open.addEventListener('click', () => ui.openFile(window, row.id));
		title.append(open);
	}

	if (editable) {
		for (let handle of [num, title]) {
			handle.draggable = true;
			handle.addEventListener('dragstart', (event) => {
				let ids = picked.has(row.id) ? [...picked] : [row.id];
				startDrag(event, { items: ids }, ids.length > 1 ? `${ids.length} 篇文献` : row.title);
			});
		}
	}

	let note = el('div', 'cell note');
	note.append(el('div', 'show', row.note));
	if (row.rich) note.title = '这条备注带格式，点击后在 Zotero 笔记里编辑';

	node.append(
		num, title, note,
		el('div', 'cell cat', row.cat),
		el('div', 'cell author', row.author),
		el('div', 'cell year', row.year),
		el('div', 'cell journal', row.journal),
	);
	node._sig = signature(row);
	return node;
}

function renderRows() {
	let nodes = shown.slice(0, limit).map((row, index) => {
		let node = elements.get(row.id);
		// Never rebuild the row that is being typed in
		if (!node || (node._sig != signature(row) && editing?.id != row.id)) {
			node = buildRow(row);
			elements.set(row.id, node);
		}
		node.firstChild.textContent = index + 1;
		node.classList.toggle('on', picked.has(row.id));
		return node;
	});
	let box = $('rows');
	let keep = new Set(nodes);
	for (let node of [...box.children]) if (!keep.has(node)) node.remove();
	// Move only what is out of place, so that the focused text box isn't detached
	let current = editing && nodes.find(node => node.dataset.id == editing.id);
	let before = current?.parentNode ? nodes.indexOf(current) : -1;
	if (before >= 0) {
		for (let i = 0; i < before; i++) {
			if (nodes[i].nextSibling != nodes[i + 1] || nodes[i].parentNode != box) box.insertBefore(nodes[i], current);
		}
		let last = current;
		for (let node of nodes.slice(before + 1)) {
			if (last.nextSibling != node) last.after(node);
			last = node;
		}
	}
	else if (nodes.length != box.children.length || nodes.some((node, i) => box.children[i] != node)) {
		let top = $('scroll').scrollTop;
		box.replaceChildren(...nodes);
		$('scroll').scrollTop = top;
	}
}

// ---------------------------------------------------------------- writing remarks

function startEdit(id) {
	let row = byID.get(id);
	if (!row || editing?.id == id) return;
	if (row.rich) {
		ui.openNote(window, id);
		return;
	}
	if (!editable) return;
	let index = shown.findIndex(r => r.id == id);
	if (index >= limit) {
		limit = index + CHUNK;
		renderRows();
	}
	let cell = elements.get(id).querySelector('.note');
	let area = el('textarea');
	area.value = row.note;
	area.rows = 1;
	cell.replaceChildren(area);
	editing = { id, area, original: row.note };
	let fit = () => {
		area.style.height = 'auto';
		area.style.height = Math.max(area.scrollHeight, cell.clientHeight) + 'px';
	};
	area.addEventListener('input', () => {
		fit();
		if (!editing) return;
		clearTimeout(editing.timer);
		editing.timer = setTimeout(() => ui.save(window, id, area.value), 1500);
	});
	area.addEventListener('blur', () => {
		if (editing?.area == area) commit();
	});
	area.addEventListener('keydown', onEditKey);
	area.focus();
	area.setSelectionRange(area.value.length, area.value.length);
	fit();
	elements.get(id).scrollIntoView({ block: 'nearest' });
	$('hint').textContent = 'Enter 保存并写下一篇　Shift+Enter 换行　Esc 取消';
}

function onEditKey(event) {
	// Enter that confirms a Chinese/Japanese input method candidate is not ours
	if (event.isComposing || event.keyCode == 229) return;
	event.stopPropagation();
	if (event.key == 'Enter' && event.altKey) {
		event.preventDefault();
		event.target.setRangeText('\n', event.target.selectionStart, event.target.selectionEnd, 'end');
		event.target.dispatchEvent(new Event('input'));
	}
	else if ((event.key == 'Enter' && !event.shiftKey) || event.key == 'Tab') {
		event.preventDefault();
		let step = event.key == 'Tab' && event.shiftKey ? -1 : 1;
		let index = shown.findIndex(r => r.id == editing.id);
		let next = shown[index + step];
		while (next?.rich) next = shown[(index += step) + step];
		commit();
		if (next) startEdit(next.id);
	}
	else if (event.key == 'Escape') {
		event.preventDefault();
		editing.area.value = editing.original;
		commit();
	}
}

async function commit() {
	if (!editing) return;
	let { id, area, timer } = editing;
	clearTimeout(timer);
	editing = null;
	let row = byID.get(id);
	let value = area.value.replace(/\s+$/, '');
	let node = elements.get(id);
	let before = row.note;
	row.note = value;
	node?.querySelector('.note').replaceChildren(el('div', 'show', value));
	if (node) node._sig = signature(row);
	$('hint').textContent = IDLE_HINT;
	if (!await ui.save(window, id, value)) {
		// Not saved: put what was typed back so that it isn't lost
		row.note = before;
		if (!editing) {
			startEdit(id);
			if (editing) editing.area.value = value;
		}
	}
}

// ---------------------------------------------------------------- selecting rows

function pick(id, event) {
	if (event.shiftKey && anchorID) {
		let a = shown.findIndex(r => r.id == anchorID), b = shown.findIndex(r => r.id == id);
		if (a > b) [a, b] = [b, a];
		for (let row of shown.slice(Math.max(a, 0), b + 1)) picked.add(row.id);
	}
	else {
		picked.has(id) ? picked.delete(id) : picked.add(id);
		anchorID = id;
	}
	renderPicked();
}

function renderPicked() {
	for (let [id, node] of elements) node.classList.toggle('on', picked.has(id));
	$('picked').hidden = !picked.size;
	$('picked-n').textContent = `已选 ${picked.size} 篇`;
	$('picked-cat').hidden = !editable;
}

// ---------------------------------------------------------------- folder popup

let popIDs = [];

function openPop(anchor, ids) {
	popIDs = ids;
	let pop = $('pop');
	pop.hidden = false;
	$('pop-input').value = '';
	renderPop();
	let box = anchor.getBoundingClientRect?.() || anchor;
	pop.style.left = Math.max(8, Math.min(box.left, innerWidth - pop.offsetWidth - 8)) + 'px';
	let below = box.bottom + 2;
	pop.style.top = Math.max(8, below + pop.offsetHeight > innerHeight - 8 ? box.top - pop.offsetHeight - 2 : below) + 'px';
	$('pop-input').focus();
}

function closePop() {
	$('pop').hidden = true;
	popIDs = [];
}

function renderPop() {
	let query = $('pop-input').value.trim();
	let list = cats.filter(c => c.name.toLowerCase().includes(query.toLowerCase()));
	let targets = popIDs.map(id => byID.get(id)).filter(Boolean);
	let nodes = list.map((c) => {
		let label = el('label');
		let box = el('input');
		box.type = 'checkbox';
		let n = targets.filter(row => row.cats.includes(c.id)).length;
		box.checked = n && n == targets.length;
		box.indeterminate = n > 0 && n < targets.length;
		box.addEventListener('change', () => setCategory(c.id, box.checked));
		label.style.paddingInlineStart = 6 + (query ? 0 : c.level * 14) + 'px';
		label.append(box, el('span', 'icon'), c.name);
		return label;
	});
	if (query && !cats.some(c => c.name == query)) {
		let button = el('button', '', `新建“${query}”`);
		button.addEventListener('click', createFromPop);
		nodes.push(button);
	}
	if (!nodes.length) nodes.push(el('p', '', '还没有文件夹，输入名字新建一个'));
	$('pop-list').replaceChildren(...nodes);
}

async function setCategory(id, on) {
	await attempt(() => (on ? store.moveItems(popIDs, id) : store.moveItems(popIDs, null, [id])));
	await load();
	if (!$('pop').hidden) renderPop();
}

async function createFromPop() {
	let name = $('pop-input').value.trim();
	if (!name) return;
	let existing = cats.find(c => c.name == name);
	let id = existing?.id || await attempt(() => store.createFolder(view.library, name));
	if (!id) return;
	$('pop-input').value = '';
	await setCategory(id, true);
}

async function attempt(fn) {
	try {
		return await fn();
	}
	catch (e) {
		Zotero.logError(e);
		Services.prompt.alert(window, '没有完成', e.message || String(e));
		return null;
	}
}

// ---------------------------------------------------------------- events

function init() {
	try {
		Object.assign(view, JSON.parse(Zotero.Prefs.get(PREF, true) || '{}'));
	}
	catch (e) {
		Zotero.logError(e);
	}
	if (typeof view.folder == 'number') filter = view.folder;
	// Follow the font size chosen in Zotero's settings
	document.documentElement.style.fontSize = 13 * (parseFloat(Zotero.Prefs.get('fontSize')) || 1) + 'px';
	applyWidths();
	renderHead();

	$('rows').addEventListener('contextmenu', (event) => {
		if (event.target.localName == 'textarea') return;
		event.preventDefault();
		let row = byID.get(Number(event.target.closest('.row')?.dataset.id));
		if (row) rowMenu(row, event.clientX, event.clientY);
	});
	$('rows').addEventListener('click', (event) => {
		let node = event.target.closest('.row');
		if (!node) return;
		let id = Number(node.dataset.id);
		if (event.target.closest('.note') && event.target.localName != 'textarea') startEdit(id);
		else if (event.target.closest('.num')) pick(id, event);
		else if (event.target.closest('.cat') && editable) openPop(event.target.closest('.cat'), [id]);
	});
	$('search').addEventListener('input', () => {
		limit = CHUNK;
		refresh();
	});
	$('search').addEventListener('keydown', (event) => {
		if (event.key == 'Escape') {
			$('search').value = '';
			refresh();
		}
	});
	$('library').addEventListener('change', async () => {
		await commit();
		view.library = Number($('library').value);
		filter = 'all';
		view.folder = null;
		picked.clear();
		elements.clear();
		saveView();
		load();
	});
	$('scroll').addEventListener('scroll', () => {
		let box = $('scroll');
		if (limit < shown.length && box.scrollTop + box.clientHeight > box.scrollHeight - 800) {
			limit += CHUNK;
			renderRows();
		}
	});
	$('new-cat').addEventListener('click', () => startNaming({}));
	dropTarget($('folders-head'), null);
	addEventListener('dragend', endDrag);
	$('hint').textContent = IDLE_HINT;
	$('picked-cat').addEventListener('click', () => openPop($('picked-cat'), [...picked]));
	$('picked-clear').addEventListener('click', () => {
		picked.clear();
		renderPicked();
	});
	$('pop-input').addEventListener('input', renderPop);
	$('pop-input').addEventListener('keydown', (event) => {
		if (event.isComposing || event.keyCode == 229) return;
		if (event.key == 'Enter') createFromPop();
	});
	addEventListener('pointerdown', (event) => {
		if (drag) endDrag(); // the dragged node was re-rendered, so its dragend never came
		if (!$('pop').hidden && !event.target.closest('#pop')) closePop();
		if (!$('menu').hidden && !event.target.closest('#menu')) closeMenu();
	}, true);
	addEventListener('keydown', (event) => {
		if (event.key == 'Escape') {
			closePop();
			closeMenu();
		}
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() == 'f') {
			event.preventDefault();
			event.stopPropagation();
			$('search').select();
		}
	}, true);

	let off = store.onChange(load);
	addEventListener('unload', () => {
		commit();
		off();
	});
	load().catch(e => Zotero.logError(e));
}

window.LitTable = { commit, load };
addEventListener('DOMContentLoaded', init);

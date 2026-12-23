/* global Zotero, Services, Components, Cc, Ci */
var chromeHandle;
var LitNotes;

function install() {}
function uninstall() {}

async function startup({ id, version, rootURI }) {
	await Zotero.initializationPromise;
	chromeHandle = Cc['@mozilla.org/addons/addon-manager-startup;1']
		.getService(Ci.amIAddonManagerStartup)
		.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [
			['content', 'litnotes', rootURI + 'content/'],
		]);
	let scope = { Zotero, Services, DOMParser, setTimeout, clearTimeout };
	Services.scriptloader.loadSubScriptWithOptions('chrome://litnotes/content/store.js', { target: scope, ignoreCache: true });
	Services.scriptloader.loadSubScriptWithOptions('chrome://litnotes/content/ui.js', { target: scope, ignoreCache: true });
	Services.scriptloader.loadSubScriptWithOptions('chrome://litnotes/content/listedit.js', { target: scope, ignoreCache: true });
	LitNotes = scope.LitNotes;
	Zotero.LitNotes = LitNotes;
	await LitNotes.store.init();
	LitNotes.ui.init(id);
	// Windows that were already open (plugin installed or enabled while Zotero is running)
	for (let window of Zotero.getMainWindows()) {
		LitNotes.ui.addToWindow(window);
	}
}

function onMainWindowLoad({ window }) {
	LitNotes?.ui.addToWindow(window);
}

function onMainWindowUnload({ window }) {
	LitNotes?.ui.removeFromWindow(window);
}

// Zotero 11+: a window can have several library tabs, each with its own toolbar
function onLibraryViewLoad({ window, libraryView }) {
	LitNotes?.ui.addToolbarButton(window, libraryView);
}

function onLibraryViewUnload() {}

async function shutdown() {
	if (LitNotes) {
		await LitNotes.ui.destroy();
		await LitNotes.store.flush();
		LitNotes.store.destroy();
	}
	delete Zotero.LitNotes;
	LitNotes = null;
	chromeHandle?.destruct();
	chromeHandle = null;
}

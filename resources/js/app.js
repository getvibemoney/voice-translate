/* Voice Translate is a thin companion: dictation apps own audio, ASR and paste, llama.cpp owns the model. */
var profile;
var news;
var paths;
var preferences;
var historyEntries = [];
var latestTranslation = null;
var historyPoller = null;
var trayState = null;
var pluginFailures = [];
var historyKey = '';
var recording = false;
var lastSpoken = null;
var pendingEffects = [];
var settingsQueue = Promise.resolve();
var PREFS_KEY = 'voicebridge-preferences-v1';
var INSTANCE_KEY = 'voicebridge-instance';

async function loadPreferences() {
    var defaults = {
        autostart: false,
        autoPrepare: true,
        selectedModelPath: '',
        serverArgs: '',
        sourceLanguage: profile.defaultSourceLanguage,
        targetLanguage: profile.defaultTargetLanguage,
        styleId: profile.defaultStyle,
        styleOverrides: {},
        plugins: {},
        hotkeys: {},
        dictationMode: profile.dictation.mode,
        dictationSounds: profile.dictation.sounds,
        dictationSound: profile.dictation.sound,
        translateSound: profile.dictation.translateSound,
        historyKeep: '',
        dictationVolume: profile.dictation.volume,
        selectionLanguage: profile.selection.defaultLanguage,
        locale: '',
        theme: 'system',
        showNews: true,
        workMode: profile.workModes[0].id,
        seenVersion: profile.firstRelease
    };
    try {
        var saved = JSON.parse(await Neutralino.storage.getData(PREFS_KEY));
        return Object.assign(defaults, saved);
    } catch (_) {
        defaults.seenVersion = NL_APPVERSION;
        return defaults;
    }
}

async function savePreferences() {
    await Neutralino.storage.setData(PREFS_KEY, JSON.stringify(preferences));
}

async function refreshStatus() {
    var cards = [];
    var dictation = [];
    var translatorStatus = null;
    var shortcut = null;
    var dictateShortcut = null;
    var plugins = activePlugins();
    var dictationPlugins = activePlugins('dictation');
    for (var i = 0; i < plugins.length; i += 1) {
        var status;
        try {
            status = await plugins[i].status();
        } catch (error) {
            status = { cards: [{ label: plugins[i].id, text: errorText(error), ok: false }] };
        }
        cards = cards.concat(status.cards);
        shortcut = shortcut || status.shortcut;
        dictateShortcut = dictateShortcut || status.dictateShortcut;
        if (plugins[i] === translator()) translatorStatus = status;
        else if (dictationPlugins.indexOf(plugins[i]) >= 0) dictation.push({ plugin: plugins[i], status: status });
    }
    renderStatus(cards);
    if (shortcut) byId('shortcut').textContent = humanShortcut(shortcut);
    byId('dictateKeys').hidden = !dictateShortcut;
    byId('dictateShortcut').textContent = humanShortcut(dictateShortcut);
    var installed = dictation.filter(function(item) { return item.status.installed; });
    var connected = (installed.length > 0 || !dictation.length)
        && installed.every(function(item) { return item.status.connected; });
    return {
        dictation: installed,
        connected: connected,
        ready: connected && !!translatorStatus && translatorStatus.connected
    };
}

function appExecutablePath() {
    var firstArg = Array.isArray(NL_ARGS) && NL_ARGS.length ? String(NL_ARGS[0]) : '';
    if (firstArg && firstArg.indexOf('--') !== 0) {
        return /^([a-z]:)?[\\/]/i.test(firstArg) ? firstArg : joinPath(NL_CWD, firstArg);
    }
    if (NL_OS === 'Windows') {
        return /\.exe$/i.test(NL_PATH)
            ? NL_PATH
            : joinPath(NL_PATH, 'voice-translate-win_x64.exe');
    }
    if (/voice-translate-mac_/i.test(NL_PATH)) return NL_PATH;
    return joinPath(NL_PATH, 'voice-translate-mac_universal');
}

function xmlEscape(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

async function setAutostart(enabled) {
    if (NL_OS === 'Windows') {
        var command = '"' + appExecutablePath() + '" --window-hidden=true --startup';
        var escapedCommand = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        var regFile = 'Windows Registry Editor Version 5.00\r\n\r\n'
            + '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run]\r\n'
            + (enabled
                ? '"VoiceTranslate"="' + escapedCommand + '"\r\n'
                : '"VoiceTranslate"=-\r\n');
        await Neutralino.filesystem.writeFile(paths.autostartReg, regFile);
        try {
            await run('reg.exe', ['IMPORT', paths.autostartReg]);
        } finally {
            if (await exists(paths.autostartReg)) {
                await Neutralino.filesystem.remove(paths.autostartReg);
            }
        }
        return;
    }

    if (enabled) {
        var launchAgentDirectory = parentPath(paths.launchAgent);
        if (!await exists(launchAgentDirectory)) {
            await Neutralino.filesystem.createDirectory(launchAgentDirectory);
        }
        var executable = xmlEscape(appExecutablePath());
        var plist = '<?xml version="1.0" encoding="UTF-8"?>\n'
            + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
            + '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
            + '<plist version="1.0"><dict>'
            + '<key>Label</key><string>local.voicebridge.app</string>'
            + '<key>ProgramArguments</key><array><string>' + executable + '</string>'
            + '<string>--window-hidden=true</string><string>--startup</string></array>'
            + '<key>RunAtLoad</key><true/>'
            + '</dict></plist>\n';
        await Neutralino.filesystem.writeFile(paths.launchAgent, plist);
    } else if (await exists(paths.launchAgent)) {
        await Neutralino.filesystem.remove(paths.launchAgent);
    }
}

async function failedSelfChecks() {
    var failed = [];
    for (var i = 0; i < profile.selfCheck.length; i += 1) {
        var check = profile.selfCheck[i];
        var output = await translator().translate(check.text);
        if (output.indexOf(check.mustContain) < 0) failed.push(check.mustContain);
    }
    return failed;
}

function readyNotice(text) {
    if (activePlugins('dictation').length) showNotice(text, 'success');
    else showNotice(t('notice.noDictation'), 'warn');
}

function installerFor(manifest) {
    return manifest.installers && manifest.installers[NL_OS + '-' + NL_ARCH];
}

/* A missing plugin app is installed by its own silent installer once the user agrees. */
async function installPlugin(manifest) {
    var name = itemName(manifest, 'plugin.name.');
    var setup = installerFor(manifest);
    var text = t('plugins.installText', { name: name, size: setup.size, license: manifest.license, url: manifest.homepage });
    if (!await askUser(t('plugins.installTitle', { name: name }), text)) return false;
    showNotice(t('notice.installing', { name: name }));
    await pluginRegistry[manifest.id].install(setup);
    pluginFailures = await loadPlugins();
    renderPluginList();
    return true;
}

async function setupAll(allowDownload, forceReload, reconnect, doneText) {
    var state = await refreshStatus();
    var missing = !state.dictation.length && profile.plugins.find(function(manifest) {
        return manifest.role === 'dictation' && installerFor(manifest);
    });
    if (missing && await installPlugin(missing)) state = await refreshStatus();
    await translator().prepare(allowDownload, forceReload);
    for (var i = 0; i < state.dictation.length; i += 1) {
        var item = state.dictation[i];
        if (reconnect || !item.status.connected) {
            showNotice(t('notice.connecting'));
            await item.plugin.connect();
        }
    }
    await setAutostart(preferences.autostart);
    var failed = await failedSelfChecks();
    await refreshStatus();
    if (failed.length) showNotice(t('notice.timeChanged', { times: failed.join(', ') }), 'warn');
    else readyNotice(doneText || t('notice.ready'));
}

async function toggleDictation(mode) {
    var plugin = activePlugins('dictation').find(function(item) { return item.toggle; });
    if (!plugin) throw new Error(t('notice.noDictation'));
    if (mode === 'translate') {
        var status = await plugin.status();
        if (status.connected) await translator().prepare(false, false);
        else await setupAll(true, false, false);
    }
    if (mode === 'translate') await Promise.all(activePlugins('indicator').map(function(item) { return item.send('armed'); }));
    await plugin.toggle(mode);
    showNotice(t('notice.pressAgain'), 'success');
}

/* The tray item ends a recording that no key holds. */
function stopRecording(mode) {
    var plugin = activePlugins('dictation').find(function(item) { return item.toggle; });
    if (!plugin) return Promise.resolve();
    return plugin.toggle(mode).catch(function(error) {
        showNotice(errorText(error), 'error');
    });
}

function autosave(step) {
    settingsQueue = settingsQueue.then(step).catch(function(error) { showNotice(errorText(error), 'error'); });
}

/* Every change is saved at once. What it needs besides that is named in profile.settingEffects. */
async function saveSettings() {
    var old = JSON.parse(JSON.stringify(preferences));
    readPreferencesFromUi();
    var changed = Object.keys(preferences).filter(function(key) {
        return JSON.stringify(old[key]) !== JSON.stringify(preferences[key]);
    });
    if (!changed.length && !pendingEffects.length) return;
    await savePreferences();
    pendingEffects = pendingEffects.concat(changed.map(function(key) { return profile.settingEffects[key]; }));
    await applyEffects();
}

/* Reconnecting restarts the dictation app, so a running recording goes first. */
async function applyEffects() {
    if (recording) return showNotice(t('notice.savedLater'), 'success');
    var effects = pendingEffects;
    pendingEffects = [];
    try {
        await runEffects(function(name) { return effects.indexOf(name) >= 0; });
    } catch (error) {
        pendingEffects = effects.concat(pendingEffects);
        throw error;
    }
}

async function runEffects(has) {
    if (has('plugins')) pluginFailures = await loadPlugins();
    if (has('autostart')) await setAutostart(preferences.autostart);
    if (has('sound') || has('translateSound')) {
        await Promise.all(activePlugins('indicator').map(async function(plugin) {
            await plugin.configure();
            await plugin.send(has('translateSound') ? 'play translate' : 'play');
        }));
    }
    if (has('reload') || !(await refreshStatus()).connected) {
        showNotice(t('notice.connecting'));
        await setupAll(true, has('reload'), false, t('notice.saved'));
    } else showNotice(t('notice.saved'), 'success');
    if (!has('plugins')) return;
    await translator().loadModels();
    syncPreferencesToUi();
    await refreshStatus();
    await refreshHistory();
    await finishStartup();
}

function workModeName(mode) {
    return itemName(mode, 'workMode.name.');
}

function nextWorkMode() {
    var modes = profile.workModes;
    return modes[(modes.indexOf(workMode()) + 1) % modes.length].id;
}

/* The page answers at once. Saving and the mode's own plugin follow in the background. */
function changeWorkMode(id) {
    preferences.workMode = id;
    markWorkMode();
    autosave(async function() {
        await updateTray();
        await savePreferences();
        await applyModePlugins();
    });
}

async function updateTray() {
    var items = [
        { id: 'open', text: t('tray.open', { name: profile.name }) },
        { id: 'copy-last', text: t(latestTranslation ? 'tray.copyLast' : 'tray.noLast'), isDisabled: !latestTranslation },
        { text: '-' }
    ].concat(profile.workModes.map(function(mode) {
        return { id: 'mode-' + mode.id, text: workModeName(mode), isChecked: mode === workMode() };
    }), [{ text: '-' }, { id: 'quit', text: t('tray.quit') }]);
    if (recording) items.unshift({ id: 'finish', text: t('tray.finish') });
    var icon = recording ? profile.tray.recordingIcon : workMode().trayIcon;
    var nextState = icon + JSON.stringify(items);
    if (nextState === trayState) return;
    var tray = activePlugins('tray').find(function(plugin) { return plugin.status().connected; });
    if (tray) await tray.show(icon, items);
    else await Neutralino.os.setTray({ icon: icon, menuItems: items });
    trayState = nextState;
}

function recordingDone() {
    profile.dictation.historyDelaysMs.forEach(function(delay) { setTimeout(refreshHistory, delay); });
}

function setRecording(on) {
    recording = on;
    if (!on && pendingEffects.length) autosave(applyEffects);
    return updateTray();
}

/* Only a translation is spoken: the dictation keys stay plain typing in every mode. */
function speakNewEntry() {
    var entry = historyEntries[0];
    var stamp = entry ? entry.timestamp : 0;
    var fresh = lastSpoken !== null && stamp > lastSpoken;
    lastSpoken = stamp;
    var speaker = activePlugins('speech')[0];
    if (fresh && speaker && entry.translated) speaker.say(entry.text).catch(function(error) { showNotice(errorText(error), 'error'); });
}

async function refreshHistory() {
    var plugin = activePlugins('dictation').find(function(item) { return item.history; });
    try {
        var allEntries = plugin ? await plugin.history() : [];
        var nextKey = JSON.stringify(allEntries);
        latestTranslation = allEntries.find(function(entry) { return entry.translated; }) || null;
        if (nextKey !== historyKey) {
            historyKey = nextKey;
            historyEntries = allEntries;
            renderHistory();
            speakNewEntry();
        }
        await updateTray();
    } catch (error) {
        if (!historyEntries.length) renderHistory(t('history.failed', { error: errorText(error) }));
    }
}

async function copyText(text) {
    await Neutralino.clipboard.writeText(text);
    showNotice(t('notice.copied'), 'success');
}

/* The window comes back where it was closed; only the first opening is centered, by the config. */
async function showMainWindow() {
    if (await Neutralino.window.isMinimized()) await Neutralino.window.unminimize();
    await Neutralino.window.show();
    await Neutralino.window.focus();
    await showNews();
    await refreshHistory();
    await refreshStatus();
}

async function quit() {
    try {
        var trays = activePlugins('tray').map(function(plugin) { return plugin.disconnect(); });
        await withTimeout(Promise.all(trays.concat([translator().stop(), stopCommands()])), 5000, 'stop');
    } catch (_) {}
    Neutralino.app.exit();
}

function trayCommand(id) {
    if (id === 'open') showMainWindow();
    else if (id === 'finish') stopRecording('translate');
    else if (id === 'copy-last') copyText(latestTranslation.text);
    else if (id === 'quit') quit();
    else if (id.indexOf('mode-') === 0) changeWorkMode(id.slice('mode-'.length));
}

/*
 * A lost link to the core leaves the page deaf: no close click, no tray menu, no hotkey translation.
 * A reload reconnects; a link that keeps dropping is left alone rather than reloaded in a loop.
 */
function reconnect() {
    var now = Date.now();
    var recent = JSON.parse(sessionStorage.getItem('reconnects') || '[]').filter(function(time) { return now - time < 60000; });
    if (recent.length >= 3) return;
    sessionStorage.setItem('reconnects', JSON.stringify(recent.concat(now)));
    setTimeout(function() { location.reload(); }, 1000);
}

function bindNativeEvents() {
    Neutralino.events.on('serverOffline', reconnect);
    Neutralino.events.on('windowClose', function() {
        if (document.activeElement) document.activeElement.blur();
        if (trayState) Neutralino.window.hide();
        else quit();
    });
    Neutralino.events.on('spawnedProcess', onSpawnedProcess);
    Neutralino.events.on('trayMenuItemClicked', function(event) {
        if (event.detail && event.detail.id) trayCommand(event.detail.id);
    });
}

async function runAtLogin() {
    await Neutralino.window.hide();
    var state = await refreshStatus();
    if (preferences.autoPrepare) {
        if (state.connected) {
            await translator().prepare(false, false);
            await refreshStatus();
            readyNotice(t('notice.ready'));
        } else await setupAll(false, false, false);
    }
    await finishStartup();
}

async function finishStartup() {
    var failures = pluginFailures.join('; ');
    if (failures) showNotice(failures, 'error');
    await Neutralino.storage.setData('voicebridge-last-error', failures);
}

async function reportFailure(error) {
    try { await Neutralino.storage.setData('voicebridge-last-error', errorText(error)); } catch (_) {}
    showNotice(errorText(error), 'error');
    if (NL_ARGS.indexOf('--startup') < 0) return;
    try { await Neutralino.os.showNotification('Voice Translate', errorText(error), 'ERROR'); } catch (_) {}
}

/* A second copy would double the helpers: both would react to every selection and touch the clipboard. */
async function anotherInstanceRuns() {
    var saved = '';
    try { saved = await Neutralino.storage.getData(INSTANCE_KEY); } catch (_) {}
    if (saved && saved !== String(NL_PID)) {
        var result = NL_OS === 'Windows'
            ? await run('tasklist.exe', ['/FI', 'PID eq ' + saved, '/NH', '/FO', 'CSV'], { ignoreExitCode: true })
            : await run('ps', ['-p', saved, '-o', 'comm='], { ignoreExitCode: true });
        if (result.stdOut.indexOf(appExecutablePath().split(/[\\/]/).pop()) >= 0) return true;
    }
    await Neutralino.storage.setData(INSTANCE_KEY, String(NL_PID));
    return false;
}

async function initialize() {
    bindNativeEvents();
    try {
        profile = JSON.parse(await Neutralino.resources.readFile('/resources/profiles/voice-translate.json'));
        news = JSON.parse(await Neutralino.resources.readFile('/resources/news.json'));
        paths = await buildPaths();
        preferences = await loadPreferences();
        applyTheme();
        if (!await exists(paths.logs)) await Neutralino.filesystem.createDirectory(paths.logs);
        await loadLocale();
        translatePage();
        if (await anotherInstanceRuns()) {
            if (NL_ARGS.indexOf('--startup') < 0) {
                await Neutralino.os.showNotification(profile.name, t('notice.alreadyRunning'));
            }
            Neutralino.app.exit();
            return;
        }
        await stopOrphans();
        pluginFailures = await loadPlugins();
        await updateTray();
        syncPreferencesToUi();
        readPreferencesFromUi();
        if (NL_OS === 'Darwin') byId('shortcut').textContent = '⌥ + Shift + Space';
        bindUi();
        await refreshHistory();
        var signalled = activePlugins('indicator').length > 0;
        historyPoller = setInterval(refreshHistory, signalled ? profile.dictation.historyIdlePollMs : profile.dictation.historyPollMs);

        if (NL_ARGS.indexOf('--startup') >= 0) {
            await runAtLogin();
            return;
        }

        await showNews();
        var state = await refreshStatus();
        await savePreferences();
        if (!state.ready) {
            showNotice(t('notice.firstRun'));
            await setupAll(true, false, false);
        } else {
            await setAutostart(preferences.autostart);
            if (preferences.autoPrepare) {
                showNotice(t('notice.starting'));
                await translator().prepare(false, false);
                await refreshStatus();
            }
            readyNotice(t('notice.ready'));
        }
        await finishStartup();
    } catch (error) {
        await reportFailure(error);
    }
}

Neutralino.events.on('ready', initialize);
Neutralino.init();

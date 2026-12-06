/* DOM rendering and input binding. Lists here are built from the profile and plugin status. */
var activeStyleId = null;
var noticeTimer = null;

function byId(id) {
    return document.getElementById(id);
}

/* Every message of the app goes through here. How long each type stays is in profile.notices. */
function showNotice(message, type) {
    var node = byId('notice');
    var kind = type || 'info';
    var rule = profile ? profile.notices[kind] : { icon: 'alert', hideMs: 0 };
    clearTimeout(noticeTimer);
    node.hidden = !message;
    if (!message) return;
    node.className = 'notice ' + kind;
    node.textContent = '';
    node.appendChild(icon(rule.icon));
    node.appendChild(element('span', '', message));
    if (rule.hideMs) noticeTimer = setTimeout(showNotice, rule.hideMs);
    if (kind === 'error' && paths) Neutralino.filesystem.appendFile(joinPath(paths.logs, 'voice-translate.log'), new Date().toISOString() + ' ' + message + '\n').catch(function() {});
}

/* Hints live in one bubble: a page shows only its settings. */
function setHelp(node, text) {
    var button = node.querySelector('.help') || node.appendChild(element('button', 'help'));
    button.type = 'button';
    button.setAttribute('aria-label', text);
    if (!button.firstChild) button.appendChild(icon('about'));
}

function showHelp(button) {
    var bubble = byId('helpBubble');
    bubble.textContent = button.getAttribute('aria-label');
    bubble.hidden = false;
    bubble.style.setProperty('left', '0');
    var spot = button.getBoundingClientRect();
    var middle = spot.left + spot.width / 2;
    var left = Math.max(8, Math.min(middle - bubble.offsetWidth / 2, innerWidth - bubble.offsetWidth - 8));
    var above = spot.top > bubble.offsetHeight + 12;
    bubble.classList.toggle('below', !above);
    bubble.style.setProperty('left', left + 'px');
    bubble.style.setProperty('top', (above ? spot.top - bubble.offsetHeight - 8 : spot.bottom + 8) + 'px');
    bubble.style.setProperty('--tail', middle - left + 'px');
}

/* The app's own question window: system boxes do not follow the theme. */
function askUser(title, text) {
    var dialog = byId('askDialog');
    byId('askTitle').textContent = title;
    byId('askText').textContent = text;
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise(function(resolve) {
        dialog.addEventListener('close', function() { resolve(dialog.returnValue === 'yes'); }, { once: true });
    });
}

function fillFeatures(list, features) {
    list.innerHTML = '';
    features.forEach(function(feature) {
        var row = element('div', 'setting feature');
        var text = element('span');
        text.appendChild(element('b', '', t('feature.name.' + feature.id)));
        text.appendChild(element('small', '', t('feature.text.' + feature.id)));
        row.appendChild(icon(feature.icon));
        row.appendChild(text);
        if (feature.since === NL_APPVERSION) row.appendChild(element('em', 'tag', t('news.tag')));
        list.appendChild(row);
    });
}

/* After an update, once: the features newer than the version seen last. */
async function showNews() {
    if (preferences.seenVersion === NL_APPVERSION) return;
    var fresh = news.features.filter(function(feature) {
        return feature.since.localeCompare(preferences.seenVersion, 'en', { numeric: true }) > 0;
    }).sort(function(first, second) {
        return second.since.localeCompare(first.since, 'en', { numeric: true });
    }).slice(0, news.newItems);
    preferences.seenVersion = NL_APPVERSION;
    await savePreferences();
    if (!fresh.length || !preferences.showNews) return;
    byId('newsTitle').textContent = t('news.title', { version: NL_APPVERSION });
    fillFeatures(byId('newsList'), fresh);
    byId('newsDialog').showModal();
}

function compactText(value, limit) {
    var text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
}

function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function humanShortcut(binding) {
    var names = {
        ctrl: 'Ctrl',
        shift: 'Shift',
        alt: 'Alt',
        option: '⌥',
        command: '⌘',
        meta: '⌘',
        space: 'Space'
    };
    return String(binding || '')
        .split('+')
        .map(function(key) { return names[key.toLowerCase()] || key; })
        .join(' + ');
}

function languageName(code, locale) {
    var name = new Intl.DisplayNames([locale || currentLocale], { type: 'language' }).of(code);
    return name.charAt(0).toLocaleUpperCase() + name.slice(1);
}

function applyTheme() {
    var name = themeName();
    var style = document.documentElement.style;
    style.setProperty('color-scheme', name);
    var tokens = Object.assign({}, profile.design, profile.themes[name]);
    Object.keys(tokens).forEach(function(token) {
        style.setProperty('--' + token, typeof tokens[token] === 'number' ? tokens[token] + 'px' : tokens[token]);
    });
}

function translatePage() {
    document.documentElement.lang = currentLocale;
    document.documentElement.dir = profile.rtlLocales.indexOf(currentLocale) >= 0 ? 'rtl' : 'ltr';
    Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function(node) {
        node.textContent = t(node.dataset.t);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-t-aria]'), function(node) {
        node.setAttribute('aria-label', t(node.dataset.tAria));
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-help]'), function(node) {
        setHelp(node, t(node.dataset.help));
    });
    byId('pageTitle').textContent = document.querySelector('.nav-item.active').textContent;
}

async function changeLook() {
    preferences.locale = byId('localeSelect').value;
    preferences.theme = byId('themeSelect').value;
    await savePreferences();
    applyTheme();
    await loadLocale();
    translatePage();
    syncPreferencesToUi();
    renderHistory();
    await refreshStatus();
    await updateTray();
    await Promise.all(activePlugins('tray').map(function(plugin) { return plugin.configure(); }));
    await Promise.all(activePlugins().filter(function(plugin) {
        return profile[plugin.id] && profile[plugin.id].labels;
    }).map(function(plugin) { return plugin.restart(); }));
    showNotice(t('notice.saved'), 'success');
}

function toggleMenu(open) {
    byId('nav').classList.toggle('open', open);
    byId('scrim').hidden = !open;
    byId('menuButton').setAttribute('aria-expanded', String(open));
}

function navItem(page) {
    return document.querySelector('.nav-item[data-page="' + page + '"]');
}

function showPage(page) {
    Array.prototype.forEach.call(document.querySelectorAll('.page'), function(section) {
        section.hidden = section.id !== 'page-' + page;
    });
    Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function(item) {
        item.classList.toggle('active', item.dataset.page === page);
    });
    byId('pageTitle').textContent = navItem(page).textContent;
    toggleMenu(false);
}

/* Home stays clean: only what needs attention, folded into one line. */
function renderStatus(cards) {
    var problems = cards.filter(function(card) { return !card.ok; });
    var grid = byId('statusGrid');
    grid.innerHTML = '';
    problems.forEach(function(card) {
        var item = element('div', 'status-card');
        item.title = card.text;
        item.appendChild(element('span', 'dot warn'));
        var label = element('div');
        label.appendChild(element('b', '', card.label));
        label.appendChild(element('small', '', compactText(card.text, 22)));
        item.appendChild(label);
        grid.appendChild(item);
    });
    byId('statusBox').hidden = !problems.length;
    byId('statusTitle').textContent = t('home.problems', { count: problems.length });
    byId('barDot').className = 'dot ' + (problems.length ? 'warn' : 'ok');
    byId('barModel').textContent = translator().activeModel().displayName;
}

function hasHotkey(plugin) {
    return !!plugin.hotkey && !!plugin.hotkey();
}

function renderPluginSurface() {
    var dictation = activePlugins('dictation');
    byId('actions').hidden = !dictation.some(function(plugin) { return plugin.toggle; });
    byId('historyCard').hidden = !dictation.some(function(plugin) { return plugin.history; });
    byId('historyClear').hidden = !dictation.some(function(plugin) { return plugin.clearHistory; });
    navItem('history').hidden = byId('historyCard').hidden;
    byId('dictationSettings').hidden = !dictation.length;
    navItem('recording').hidden = !dictation.length;
    var keys = byId('pluginKeys');
    keys.innerHTML = '';
    profile.plugins.filter(function(manifest) {
        return pluginEnabled(manifest) && pluginRegistry[manifest.id] && hasHotkey(pluginRegistry[manifest.id]);
    }).forEach(function(manifest) {
        var row = element('div', 'shortcut-row');
        row.appendChild(element('kbd', '', pluginRegistry[manifest.id].hotkey()));
        setHelp(row.appendChild(element('span', '', itemName(manifest, 'plugin.name.'))), t('help.' + manifest.id));
        keys.appendChild(row);
    });
    byId('moreKeys').hidden = !keys.children.length;
    byId('moreKeysCount').textContent = keys.children.length;
    var modeKey = byId('workModeKey');
    var tray = activePlugins('tray')[0];
    modeKey.hidden = !tray;
    if (modeKey.children[1]) modeKey.children[1].remove();
    if (tray) modeKey.appendChild(hotkeyButton(tray));
    var styles = byId('styleKeys');
    styles.innerHTML = '';
    activePlugins('selection').forEach(function(plugin) {
        plugin.styleHotkeys().forEach(function(item) {
            var row = element('div', 'shortcut-row');
            row.appendChild(hotkeyButton(item));
            row.appendChild(element('span', '', item.name));
            styles.appendChild(row);
        });
    });
    byId('styleKeysField').hidden = !styles.children.length;
}

/* Letters only: every adapter maps them the same way. Esc cancels, Backspace returns the default. */
function hotkeyFromEvent(event) {
    var key = /^Key([A-Z])$/.exec(event.code);
    if (!key || !(event.ctrlKey || event.altKey || event.metaKey)) return '';
    var hotkey = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift',
        event.metaKey && (NL_OS === 'Darwin' ? 'Cmd' : 'Win'), key[1]].filter(Boolean).join('+');
    return /^(Ctrl|Cmd)\+[ACVXZ]$/.test(hotkey) ? '' : hotkey;
}

function hotkeyButton(plugin) {
    var button = element('button', 'hotkey-button', plugin.hotkey());
    button.type = 'button';
    button.title = t('hotkey.hint');
    button.addEventListener('click', function(event) {
        event.preventDefault();
        button.textContent = t('hotkey.press');
        button.focus();
        function finish(hotkey) {
            document.removeEventListener('keydown', onKey, true);
            button.removeEventListener('blur', onBlur);
            var saved = hotkey === undefined ? Promise.resolve() : plugin.setHotkey(hotkey);
            saved.then(function() {
                button.textContent = plugin.hotkey();
                renderPluginSurface();
                if (hotkey !== undefined) showNotice(t('notice.saved'), 'success');
            }).catch(function(error) {
                showNotice(errorText(error), 'error');
            });
        }
        function onBlur() { finish(); }
        function onKey(keyEvent) {
            if (keyEvent.key === 'Tab') return finish();
            keyEvent.preventDefault();
            keyEvent.stopPropagation();
            if (keyEvent.key === 'Escape') return finish();
            if (keyEvent.key === 'Backspace') return finish('');
            var hotkey = hotkeyFromEvent(keyEvent);
            if (hotkey) finish(hotkey);
        }
        document.addEventListener('keydown', onKey, true);
        button.addEventListener('blur', onBlur);
    });
    return button;
}

function renderWorkModes() {
    var box = byId('workModes');
    box.innerHTML = '';
    box.style.setProperty('--count', profile.workModes.length);
    profile.workModes.forEach(function(mode) {
        var button = box.appendChild(element('button', 'segment'));
        button.type = 'button';
        button.setAttribute('role', 'radio');
        button.appendChild(icon(mode.icon));
        button.appendChild(element('span', '', workModeName(mode)));
        button.addEventListener('click', function() { changeWorkMode(mode.id); });
        button.addEventListener('keydown', function(event) {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
            changeWorkMode(nextWorkMode());
            box.querySelector('.active').focus();
        });
    });
    markWorkMode();
}

/* The buttons stay in place, so the thumb slides between them. */
function markWorkMode() {
    var box = byId('workModes');
    box.style.setProperty('--active', profile.workModes.indexOf(workMode()));
    profile.workModes.forEach(function(mode, index) {
        box.children[index].classList.toggle('active', mode === workMode());
        box.children[index].setAttribute('aria-checked', String(mode === workMode()));
    });
    setHelp(byId('workModeTitle'), t('workMode.help.' + workMode().id));
}

function renderPluginList() {
    var list = byId('pluginList');
    list.innerHTML = '';
    profile.plugins.filter(function(manifest) { return !manifest.required && !manifest.mode; }).forEach(function(manifest) {
        var row = element('label', 'setting switch-row');
        row.appendChild(icon(manifest.icon));
        var text = element('span');
        var name = text.appendChild(element('b', '', itemName(manifest, 'plugin.name.')));
        var installed = !!installedPlugins[manifest.id];
        if (installed) setHelp(name, t('plugin.hint.' + manifest.id));
        else {
            var hint = text.appendChild(element('small', '', t('status.notInstalled') + (manifest.homepage ? ' · ' : '')));
            if (manifest.homepage) {
                var link = hint.appendChild(element('button', 'text-button', t('plugins.install')));
                link.type = 'button';
                link.addEventListener('click', function() {
                    if (installerFor(manifest)) autosave(function() { return installPlugin(manifest); });
                    else Neutralino.os.open(manifest.homepage);
                });
            }
        }
        var plugin = pluginRegistry[manifest.id];
        if (installed && plugin.openSettings) {
            var open = text.appendChild(element('button', 'text-button', t('plugins.settings')));
            open.type = 'button';
            open.addEventListener('click', function(event) {
                event.preventDefault();
                plugin.openSettings().catch(function(error) { showNotice(errorText(error), 'error'); });
            });
        }
        if (installed && hasHotkey(pluginRegistry[manifest.id])) text.appendChild(hotkeyButton(pluginRegistry[manifest.id]));
        var toggle = element('input');
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.dataset.plugin = manifest.id;
        toggle.id = 'plugin-' + manifest.id;
        row.htmlFor = toggle.id;
        toggle.checked = pluginEnabled(manifest);
        toggle.disabled = !installed;
        row.appendChild(text);
        row.appendChild(toggle);
        list.appendChild(row);
    });
}

function renderStyles() {
    var select = byId('styleSelect');
    select.innerHTML = '';
    profile.stylePresets.forEach(function(preset) {
        var option = element('option', '', itemName(preset, 'style.'));
        option.value = preset.id;
        select.appendChild(option);
    });
    activeStyleId = stylePreset(preferences.styleId).id;
    select.value = activeStyleId;
    byId('styleInput').value = styleInstruction(activeStyleId);
}

function commitStyleEdit() {
    var text = byId('styleInput').value.trim();
    preferences.styleOverrides = preferences.styleOverrides || {};
    if (!text || text === stylePreset(activeStyleId).instruction) delete preferences.styleOverrides[activeStyleId];
    else preferences.styleOverrides[activeStyleId] = text;
}

function modelLabel(model) {
    return model.displayName + (model.recommended ? ' · ' + t('model.recommended') : '');
}

function populateModelSelect() {
    var select = byId('modelSelect');
    var models = translator().models;
    select.innerHTML = '';
    models.forEach(function(model, index) {
        var option = element('option', '', modelLabel(model));
        option.value = String(index);
        select.appendChild(option);
    });
    var selected = models.indexOf(translator().activeModel());
    select.value = String(selected >= 0 ? selected : 0);
}

function selectedModelFromUi() {
    var select = byId('modelSelect');
    if (!select || select.value === '') return translator().activeModel();
    return translator().models[Number(select.value)] || translator().activeModel();
}

function supportedLanguages(model) {
    var capabilities = translator().capabilities(model);
    if (capabilities.supportedLanguages === 'all') return profile.languages.slice();
    var allowed = capabilities.supportedLanguages || [];
    return profile.languages.filter(function(language) {
        return allowed.indexOf(language.code) >= 0;
    });
}

function fillLanguageSelect(select, languages, selectedCode, autoName) {
    select.innerHTML = '';
    if (autoName) {
        var autoOption = element('option', '', autoName);
        autoOption.value = 'auto';
        select.appendChild(autoOption);
    }
    languages.forEach(function(language) {
        var option = element('option', '', languageName(language.code));
        option.value = language.code;
        select.appendChild(option);
    });
    var available = Array.prototype.some.call(select.options, function(option) {
        return option.value === selectedCode;
    });
    select.value = available ? selectedCode : (autoName ? 'auto' : languages[0].code);
}

function refreshLanguageUi() {
    var model = selectedModelFromUi();
    var languages = supportedLanguages(model);
    var source = preferences.sourceLanguage || profile.defaultSourceLanguage;
    var target = preferences.targetLanguage || profile.defaultTargetLanguage;
    fillLanguageSelect(byId('sourceLanguageSelect'), languages, source, t('translation.autoDetect'));
    fillLanguageSelect(byId('targetLanguageSelect'), languages, target, '');
    var pair = profile.selection.auto.languages.map(function(code) { return languageName(code); });
    fillLanguageSelect(byId('selectionLanguageSelect'), languages, preferences.selectionLanguage, t('translation.autoPair', { first: pair[0], second: pair[1] }));
    byId('languageSupportHint').textContent = translator().capabilities(model).verified ? '' : t('model.unverified');
    showShortcutHint(dictationMode(preferences.dictationMode).id);
}

function fillSelect(select, items, value, prefix) {
    select.innerHTML = '';
    items.forEach(function(item) {
        var option = element('option', '', itemName(item, prefix));
        option.value = item.id;
        select.appendChild(option);
    });
    select.value = value;
}

function separateLanguages(event) {
    var source = byId('sourceLanguageSelect');
    var target = byId('targetLanguageSelect');
    if (source.value !== target.value) return;
    (event.target === source ? target : source).value = event.target.value === 'en' ? 'ru' : 'en';
}

function showShortcutHint(mode) {
    byId('shortcutHint').textContent = t('mode.hint.' + mode);
    setHelp(byId('shortcutHint'), t('help.translate'));
}

function readPreferencesFromUi() {
    var model = selectedModelFromUi();
    preferences.selectedModelPath = model.path;
    preferences.serverArgs = byId('serverArgsInput').value.trim();
    preferences.sourceLanguage = byId('sourceLanguageSelect').value;
    preferences.targetLanguage = byId('targetLanguageSelect').value;
    preferences.selectionLanguage = byId('selectionLanguageSelect').value;
    preferences.autostart = byId('autostartToggle').checked;
    preferences.autoPrepare = byId('autoPrepareToggle').checked;
    preferences.showNews = byId('showNewsToggle').checked;
    preferences.dictationMode = byId('dictationModeSelect').value;
    preferences.historyKeep = byId('historyKeepSelect').value;
    preferences.dictationSounds = byId('dictationSoundsToggle').checked;
    preferences.dictationSound = byId('dictationSoundSelect').value;
    preferences.translateSound = byId('translateSoundSelect').value;
    preferences.dictationVolume = Number(byId('dictationVolumeInput').value);
    commitStyleEdit();
    preferences.styleId = activeStyleId;
    preferences.plugins = preferences.plugins || {};
    Array.prototype.forEach.call(byId('pluginList').querySelectorAll('input:enabled'), function(toggle) {
        preferences.plugins[toggle.dataset.plugin] = toggle.checked;
    });
}

function syncPreferencesToUi() {
    populateModelSelect();
    refreshLanguageUi();
    renderStyles();
    renderPluginList();
    renderPluginSurface();
    renderWorkModes();
    byId('autostartToggle').checked = preferences.autostart;
    byId('autoPrepareToggle').checked = preferences.autoPrepare;
    byId('showNewsToggle').checked = preferences.showNews;
    fillSelect(byId('localeSelect'), [{ id: '', name: t('app.system') }].concat(profile.locales.map(function(code) {
        return { id: code, name: languageName(code, code) };
    })), preferences.locale);
    fillSelect(byId('themeSelect'), ['system'].concat(Object.keys(profile.themes)).map(function(id) {
        return { id: id };
    }), preferences.theme, 'theme.');
    byId('dataFolder').textContent = paths.appRoot;
    byId('logFolder').textContent = paths.logs;
    renderLinks();
    news.groups.forEach(function(group) {
        fillFeatures(byId('features-' + group), news.features.filter(function(feature) { return feature.group === group; }));
    });
    fillSelect(byId('dictationModeSelect'), profile.dictation.modes, preferences.dictationMode, 'mode.name.');
    setHelp(byId('dictationModeLabel'), t('mode.description.' + dictationMode(preferences.dictationMode).id));
    fillSelect(byId('dictationSoundSelect'), profile.dictation.soundPresets, preferences.dictationSound, 'sound.');
    fillSelect(byId('translateSoundSelect'), profile.dictation.soundPresets, preferences.translateSound, 'sound.');
    byId('dictationSoundField').hidden = !activePlugins('indicator').some(function(plugin) { return plugin.option('soundApps'); });
    byId('dictationSoundsToggle').checked = preferences.dictationSounds;
    byId('dictationVolumeInput').value = preferences.dictationVolume;
    fillSelect(byId('historyKeepSelect'), profile.dictation.historyOptions, preferences.historyKeep, 'history.option.');
    byId('aboutVersion').textContent = NL_APPVERSION + ' · llama.cpp ' + profile.llamaServer.build + ' · ' + profile.model.name;
    byId('ocrField').hidden = !activePlugins('ocr').length && !activePlugins('audit').length;
    var ocrPlugin = activePlugins('ocr')[0];
    if (ocrPlugin) byId('ocrCommandInput').value = ocrPlugin.option('command');
    else if (activePlugins('audit').length) byId('ocrCommandInput').value = activePlugins('audit')[0].option('command');
    byId('serverArgsInput').value = preferences.serverArgs || '';
    setHelp(byId('modelsFolder'), t('model.addHint', { folder: translator().modelsRoot }));
}

function renderLinks() {
    Array.prototype.forEach.call(byId('appInfo').querySelectorAll('[data-link]'), function(row) { row.remove(); });
    profile.links.filter(function(link) { return link.url; }).forEach(function(link) {
        var row = element('div', 'setting');
        var open = element('button', 'button secondary compact');
        row.dataset.link = link.id;
        row.appendChild(element('b', '', t('app.link.' + link.id)));
        open.type = 'button';
        open.appendChild(element('span', '', t('common.open')));
        open.addEventListener('click', function() { Neutralino.os.open(link.url); });
        row.appendChild(open);
        byId('appInfo').appendChild(row);
    });
}

function renderHistory(emptyText) {
    var list = byId('historyList');
    list.innerHTML = '';
    if (!historyEntries.length) {
        list.appendChild(element('span', 'empty', emptyText || t('history.empty')));
        return;
    }
    historyEntries.forEach(function(entry) {
        var item = element('div', 'history-entry');
        item.appendChild(historyLine(entry.source));
        if (entry.translated) item.appendChild(historyLine(entry.text));
        list.appendChild(item);
    });
}

function historyLine(text) {
    var button = element('button', 'history-item', text);
    button.type = 'button';
    button.addEventListener('click', function() { copyText(text); });
    return button;
}

/* The first press arms the button for a moment, the second one acts. */
function bindConfirm(button, confirmText, action) {
    var label = button.querySelector('span');
    var timer = null;
    function disarm() {
        clearTimeout(timer);
        timer = null;
        label.textContent = t(label.dataset.t);
        button.classList.remove('danger');
    }
    button.addEventListener('click', function() {
        if (timer) {
            disarm();
            withButton(button, t('common.working'), action);
            return;
        }
        label.textContent = confirmText();
        button.classList.add('danger');
        timer = setTimeout(disarm, profile.confirmMs);
    });
}

async function withButton(button, pendingText, action) {
    var label = button.querySelector('span');
    var original = label.textContent;
    button.disabled = true;
    label.textContent = pendingText;
    try {
        await action();
    } catch (error) {
        try { await Neutralino.storage.setData('voicebridge-last-error', errorText(error)); } catch (_) {}
        showNotice(errorText(error), 'error');
    } finally {
        button.disabled = false;
        label.textContent = original;
    }
}

function bindUi() {
    Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function(item) {
        item.addEventListener('click', function() { showPage(item.dataset.page); });
    });
    byId('menuButton').addEventListener('click', function() { toggleMenu(!byId('nav').classList.contains('open')); });
    byId('scrim').addEventListener('click', function() { toggleMenu(false); });
    document.addEventListener('keydown', function(event) {
        if (event.key === 'Escape') toggleMenu(false);
    });
    ['mouseover', 'focusin'].forEach(function(name) {
        document.addEventListener(name, function(event) {
            var help = event.target.closest('.help');
            if (help) showHelp(help);
        });
    });
    ['mouseout', 'focusout'].forEach(function(name) {
        document.addEventListener(name, function(event) {
            if (event.target.closest('.help')) byId('helpBubble').hidden = true;
        });
    });
    byId('notice').addEventListener('click', function() { showNotice(''); });
    byId('newsClose').addEventListener('click', function() { byId('newsDialog').close(); });
    byId('askYes').addEventListener('click', function() { byId('askDialog').close('yes'); });
    byId('askNo').addEventListener('click', function() { byId('askDialog').close('no'); });
    document.querySelector('.content').addEventListener('change', function(event) {
        if (!event.target.closest('.test-card')) autosave(saveSettings);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-open]'), function(button) {
        button.addEventListener('click', function() { Neutralino.os.open(byId(button.dataset.open).textContent); });
    });
    bindConfirm(byId('historyClear'), function() { return t('history.clearConfirm'); }, async function() {
        await activePlugins('dictation').find(function(plugin) { return plugin.clearHistory; }).clearHistory();
        await refreshHistory();
        showNotice(t('history.cleared'), 'success');
    });
    byId('modelSelect').addEventListener('change', function() {
        refreshLanguageUi();
    });
    byId('sourceLanguageSelect').addEventListener('change', separateLanguages);
    byId('targetLanguageSelect').addEventListener('change', separateLanguages);
    byId('styleSelect').addEventListener('change', function() {
        commitStyleEdit();
        activeStyleId = byId('styleSelect').value;
        byId('styleInput').value = styleInstruction(activeStyleId);
    });
    byId('dictationModeSelect').addEventListener('change', function() {
        setHelp(byId('dictationModeLabel'), t('mode.description.' + this.value));
        showShortcutHint(this.value);
    });
    ['localeSelect', 'themeSelect'].forEach(function(id) {
        byId(id).addEventListener('change', function() { autosave(changeLook); });
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function() {
        if (!(preferences.theme in profile.themes)) autosave(changeLook);
    });
    byId('ocrCommandInput').addEventListener('change', function() {
        var command = this.value.trim();
        ['ocr', 'audit'].forEach(function(role) {
            activePlugins(role).forEach(function(plugin) {
                plugin.setOption('command', command).then(function() {
                    showNotice(t('notice.saved'), 'success');
                }).catch(function(error) { showNotice(errorText(error), 'error'); });
            });
        });
    });
    byId('styleResetButton').addEventListener('click', function() {
        byId('styleInput').value = stylePreset(activeStyleId).instruction;
        autosave(saveSettings);
    });
    byId('translateButton').addEventListener('click', function() {
        withButton(byId('translateButton'), t('common.working'), function() {
            return toggleDictation('translate');
        });
    });
    byId('dictateButton').addEventListener('click', function() {
        withButton(byId('dictateButton'), t('common.working'), function() {
            return toggleDictation('dictate');
        });
    });
    byId('testButton').addEventListener('click', function() {
        withButton(byId('testButton'), t('common.translating'), async function() {
            var text = byId('testInput').value.trim();
            if (!text) return;
            commitStyleEdit();
            await translator().prepare(false, false);
            byId('testOutput').textContent = await translator().translate(text, {
                sourceLanguage: byId('sourceLanguageSelect').value,
                targetLanguage: byId('targetLanguageSelect').value,
                styleId: activeStyleId
            });
        });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-refresh]'), function(button) {
        button.addEventListener('click', function() {
            withButton(button, t('common.working'), function() {
                return runEffects(function(name) { return name === 'plugins'; });
            });
        });
    });
}

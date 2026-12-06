/*
 * Plugin backed by an OS adapter: a helper program works on the desktop and shows the result, the core translates.
 * Settings and adapters are in profile[id]. The protocol is described in the adapter sources.
 */
function adapterPlugin(id) {
    var MIN_HEALTHY_RUN_MS = 5000;
    var BUILD_TIMEOUT_MS = 180000;
    var PREPARE_TIMEOUT_MS = 30000;
    var adapter = null;
    var root;
    var helper = null;
    var starting = null;

    function savedHotkey(name) {
        return (preferences.hotkeys || {})[name];
    }

    function labels() {
        var keys = profile[id].labels || {};
        return Object.keys(keys).reduce(function(all, name) {
            all[name] = t(keys[name]);
            return all;
        }, {});
    }

    function options() {
        var hotkey = savedHotkey(id);
        return Object.assign({}, profile.themes[themeName()], profile.design, profile.popup, profile[id].options, labels(), adapter.options, (preferences.adapterOptions || {})[id], plugin.extraOptions && plugin.extraOptions(), hotkey ? { hotkey: hotkey } : {}, {
            styleKeys: styleHotkeys().map(function(item) { return item.id + ':' + item.hotkey(); }).join(',')
        });
    }

    function styleHotkeys() {
        return (profile[id].styleKeys ? profile.stylePresets : []).map(function(preset) {
            var name = 'style-' + preset.id;
            return {
                id: preset.id,
                name: itemName(preset, 'style.'),
                hotkey: function() { return savedHotkey(name) || preset.hotkey; },
                setHotkey: function(hotkey) { return saveHotkey(name, hotkey); }
            };
        });
    }

    async function saveHotkey(name, hotkey) {
        preferences.hotkeys = Object.assign({}, preferences.hotkeys);
        preferences.hotkeys[name] = hotkey;
        await restart();
    }

    async function restart() {
        await savePreferences();
        if (!helper) return;
        await plugin.disconnect();
        await plugin.start();
    }

    function encode(text) {
        return btoa(String.fromCharCode.apply(null, new TextEncoder().encode(text)));
    }

    function decode(text) {
        return new TextDecoder().decode(Uint8Array.from(atob(text), function(item) { return item.charCodeAt(0); }));
    }

    async function send(line) {
        if (helper) await Neutralino.os.updateSpawnedProcess(helper.id, 'stdIn', line + '\n');
    }

    async function build() {
        var sourcePath = joinPath(root, adapter.sourceFile);
        var binaryPath = joinPath(root, adapter.binary);
        if (!await exists(root)) await Neutralino.filesystem.createDirectory(root);
        var source = await Neutralino.resources.readFile(adapter.source);
        var changed = await writeIfChanged(sourcePath, source);
        var shared = adapter.shared || {};
        for (var file in shared) {
            changed = await writeIfChanged(joinPath(root, file), await Neutralino.resources.readFile(shared[file])) || changed;
        }
        var built = await exists(binaryPath);
        if (!changed && built) return;
        // A failed build must not leave the old program to run next time.
        if (built) await Neutralino.filesystem.remove(binaryPath);
        var windir = NL_OS === 'Windows' ? await Neutralino.os.getEnv('windir') : '';
        var compiler = NL_OS === 'Windows' ? joinPath(windir, adapter.compiler) : adapter.compiler;
        var args = adapter.compilerArgs.map(function(arg) { return replaceToken(arg, 'windir', windir); });
        await run(compiler, args, { cwd: root, timeoutMs: BUILD_TIMEOUT_MS });
    }

    function direction(text) {
        var target = preferences.selectionLanguage;
        if (target !== 'auto') return { sourceLanguage: 'auto', targetLanguage: target };
        var auto = profile.selection.auto;
        var matched = (text.match(new RegExp(auto.detect, 'giu')) || []).length;
        var letters = (text.match(/\p{L}/gu) || []).length;
        var pair = matched * 2 > letters ? auto.languages : auto.languages.slice().reverse();
        return { sourceLanguage: pair[0], targetLanguage: pair[1] };
    }

    async function translated(text, style) {
        var settings = profile[id];
        if (text.length > settings.maxCharacters) return { text: t(id + '.tooLong', { count: settings.maxCharacters }), note: true };
        try {
            await withTimeout(translator().prepare(false, false), PREPARE_TIMEOUT_MS, t('notice.starting'));
            return { text: await translator().translate(text, Object.assign({ styleId: style || settings.style }, direction(text))) };
        } catch (error) {
            return { text: errorText(error), note: true };
        }
    }

    async function onLine(line) {
        var parts = line.trim().split(' ');
        if (plugin.onLine) plugin.onLine(parts);
        if (parts[0] === 'error') showNotice(t('error.hotkeyBusy', { keys: decode(parts[1]) }), 'error');
        if (parts[0] === 'novoice') showNotice(t('error.noVoice', { language: languageName(parts[1]) }), 'warn');
        if (parts[0] === 'state') await setRecording(parts[1] === 'on');
        if (parts[0] === 'done') recordingDone();
        if (parts[0] !== 'translate') return;
        var result = await translated(decode(parts[2]).trim(), parts[3]);
        await send('show ' + parts[1] + ' ' + encode(result.text) + (result.note ? ' note' : ''));
    }

    function watchLines(child) {
        var buffer = '';
        child.onOutput = function(data) {
            var lines = (buffer + data).split('\n');
            buffer = lines.pop();
            lines.forEach(onLine);
        };
    }

    async function launch() {
        if (helper) return;
        await build();
        var started = Date.now();
        var program = NL_OS === 'Windows' ? adapter.binary : joinPath(root, adapter.binary);
        var child = await spawn(program, [], { cwd: root });
        helper = child;
        child.exited.then(function() {
            if (helper !== child) return;
            helper = null;
            if (plugin.onExit) plugin.onExit();
            if (Date.now() - started > MIN_HEALTHY_RUN_MS) plugin.start().catch(function(error) { showNotice(errorText(error), 'error'); });
            else showNotice(pluginName() + ': ' + t('status.stopped'), 'error');
        });
        watchLines(child);
        await configure();
    }

    function configure() {
        var settings = options();
        return send('config ' + encode(Object.keys(settings).map(function(key) {
            return key + '=' + settings[key];
        }).join('\n')));
    }

    function pluginName() {
        return itemName(profile.plugins.find(function(item) { return item.id === id; }), 'plugin.name.');
    }

    var plugin = {
        id: id,

        init: function() {
            adapter = profile[id].adapters[NL_OS] || null;
            root = joinPath(paths.appRoot, id);
        },

        hotkey: function() {
            return options().hotkey;
        },

        setHotkey: function(hotkey) {
            return saveHotkey(id, hotkey);
        },

        styleHotkeys: styleHotkeys,

        restart: restart,

        configure: configure,

        send: send,

        encode: encode,

        decode: decode,

        option: function(key) {
            return options()[key];
        },

        setOption: function(key, value) {
            preferences.adapterOptions = Object.assign({}, preferences.adapterOptions);
            preferences.adapterOptions[id] = Object.assign({}, preferences.adapterOptions[id]);
            preferences.adapterOptions[id][key] = value;
            return restart();
        },

        installed: function() {
            return !!adapter;
        },

        status: function() {
            var cards = helper ? [] : [{ label: pluginName(), text: t('status.stopped'), ok: false }];
            return { installed: !!adapter, connected: !!helper, cards: cards };
        },

        start: function() {
            starting = starting || launch().finally(function() { starting = null; });
            return starting;
        },

        disconnect: async function() {
            if (starting) await starting.catch(function() {});
            if (!helper) return;
            var running = helper;
            helper = null;
            await stopProcess(running);
        }
    };

    return plugin;
}

/* Dictation plugin: Handy owns audio, ASR, shortcuts, paste and history; we only set its Custom provider. */
(function() {
    var settingsPath;
    var settingsBackup;
    var historyDb;
    var recordings;
    var candidates;
    var sqlModulePromise = null;
    var historyStamp = null;
    var historyCache = [];
    var TOGGLE_FLAGS = { translate: '--toggle-post-process', dictate: '--toggle-transcription' };

    function runHandy(handy, args, options) {
        options = Object.assign({}, options || {});
        if (NL_OS === 'Windows') {
            options.cwd = parentPath(handy);
            return run('handy.exe', args, options);
        }
        return run(handy, args, options);
    }

    /* The first choice is Handy's own, or the nearest that keeps at least as much: a smaller limit would delete entries. */
    function adoptedKeep(settings) {
        var options = profile.dictation.historyOptions;
        return options.find(function(item) {
            return item.retention === settings.recording_retention_period && (!item.limit || item.limit >= settings.history_limit);
        }) || options[options.length - 1];
    }

    function findHandy() {
        return firstExisting(candidates);
    }

    /* Handy may be writing the file right now: a half-written store counts as unknown. */
    async function readStore() {
        var text = await readTextIfExists(settingsPath);
        try { return text === null ? null : JSON.parse(text); } catch (_) { return null; }
    }

    function customProvider(settings) {
        if (!Array.isArray(settings.post_process_providers)) return null;
        return settings.post_process_providers.find(function(item) { return item.id === 'custom'; }) || null;
    }

    /* Handy's signal ends with a click, so an adapter that plays its own takes over. */
    function ownSounds() {
        return preferences.dictationSounds && !activePlugins('indicator').some(function(plugin) {
            return plugin.option('soundApps');
        });
    }

    function isConnected(store) {
        if (!store || !store.settings) return false;
        var settings = store.settings;
        var provider = customProvider(settings);
        var prompts = Array.isArray(settings.post_process_prompts) ? settings.post_process_prompts : [];
        var selectedPrompt = prompts.find(function(item) { return item.id === profile.handyPromptId; });
        return !!provider
            && provider.base_url === profile.endpoint
            && settings.post_process_enabled === true
            && settings.post_process_provider_id === 'custom'
            && !!settings.post_process_api_keys
            && settings.post_process_api_keys.custom === translator().apiKey
            && !!settings.post_process_models
            && settings.post_process_models.custom === profile.model.apiId
            && settings.post_process_selected_prompt_id === profile.handyPromptId
            && settings.selected_language === preferences.sourceLanguage
            && ('shortcut_activation' in settings
                ? settings.shortcut_activation === dictationMode(preferences.dictationMode).handy && settings.hold_threshold_ms === profile.dictation.holdMs
                : settings.push_to_talk === (preferences.dictationMode !== 'tap'))
            && (!preferences.historyKeep || settings.recording_retention_period === historyOption().retention)
            && (!preferences.historyKeep || !historyOption().limit || settings.history_limit === historyOption().limit)
            && (!('paste_delay_after_ms' in settings) || settings.paste_delay_after_ms >= profile.dictation.pasteRestoreMs)
            && isHidden(settings)
            && settings.audio_feedback === ownSounds()
            && (!ownSounds() || settings.audio_feedback_volume === preferences.dictationVolume / 100)
            && !!selectedPrompt
            && selectedPrompt.prompt === promptTemplate();
    }

    /* Voice Translate is the only face: Handy keeps no tray icon, windows or update prompts of its own. */
    function isHidden(settings) {
        var hidden = profile.dictation.handyHidden;
        return Object.keys(hidden).every(function(key) { return !(key in settings) || settings[key] === hidden[key]; });
    }

    function isOurs(store) {
        var settings = store && store.settings;
        return !!settings && settings.post_process_enabled === true
            && settings.post_process_selected_prompt_id === profile.handyPromptId;
    }

    async function isRunning() {
        if (NL_OS !== 'Windows') return (await run('pgrep', ['-x', 'Handy'], { ignoreExitCode: true })).exitCode === 0;
        var result = await run('tasklist.exe', ['/FI', 'IMAGENAME eq handy.exe', '/NH'], { ignoreExitCode: true });
        return /handy\.exe/i.test(result.stdOut);
    }

    async function waitRunning(wanted) {
        var deadline = Date.now() + profile.dictation.processWaitMs;
        while (await isRunning() !== wanted && Date.now() < deadline) await sleep(150);
    }

    /* Returns whether Handy ran, so the caller starts it again only then. */
    async function stopHandy() {
        if (!await isRunning()) return false;
        if (NL_OS === 'Windows') {
            await run('taskkill.exe', ['/IM', 'handy.exe', '/F'], { ignoreExitCode: true });
        } else {
            await run('pkill', ['-x', 'Handy'], { ignoreExitCode: true });
        }
        await waitRunning(false);
        return true;
    }

    async function startHandy(handy) {
        await runHandy(handy, ['--start-hidden'], { background: true });
        await waitRunning(true);
    }

    async function patchSettings() {
        var original = await Neutralino.filesystem.readFile(settingsPath);
        var store = JSON.parse(original);
        if (!store.settings) throw new Error(t('error.handySettings'));
        var settings = store.settings;
        var provider = customProvider(settings);
        if (!provider) throw new Error(t('error.handyProvider'));

        if (!await exists(settingsBackup)) {
            await Neutralino.filesystem.copy(settingsPath, settingsBackup, {
                recursive: false,
                overwrite: false,
                skip: false
            });
        }

        provider.base_url = profile.endpoint;
        settings.post_process_enabled = true;
        settings.post_process_provider_id = 'custom';
        settings.post_process_api_keys = Object.assign({}, settings.post_process_api_keys, { custom: translator().apiKey });
        settings.post_process_models = settings.post_process_models || {};
        settings.post_process_models.custom = profile.model.apiId;
        settings.post_process_selected_prompt_id = profile.handyPromptId;
        settings.selected_language = preferences.sourceLanguage;
        // Handy 0.10 replaced push_to_talk with shortcut_activation, and each version drops the key it does not know.
        settings.push_to_talk = preferences.dictationMode !== 'tap';
        settings.shortcut_activation = dictationMode(preferences.dictationMode).handy;
        settings.hold_threshold_ms = profile.dictation.holdMs;
        if (preferences.historyKeep) {
            settings.recording_retention_period = historyOption().retention;
            settings.history_limit = historyOption().limit || settings.history_limit;
        }
        // Handy puts the old clipboard back after this delay; an app that reads later pastes that old image or text.
        if ('paste_delay_after_ms' in settings) settings.paste_delay_after_ms = Math.max(settings.paste_delay_after_ms, profile.dictation.pasteRestoreMs);
        Object.assign(settings, profile.dictation.handyHidden);
        settings.audio_feedback = ownSounds();
        settings.audio_feedback_volume = preferences.dictationVolume / 100;

        var prompts = Array.isArray(settings.post_process_prompts) ? settings.post_process_prompts : [];
        settings.post_process_prompts = prompts.filter(function(item) { return item.id !== profile.handyPromptId; });
        var sourceLanguage = languageInfo(preferences.sourceLanguage);
        var targetLanguage = languageInfo(preferences.targetLanguage);
        settings.post_process_prompts.push({
            id: profile.handyPromptId,
            name: 'Voice Translate: ' + sourceLanguage.englishName + ' to ' + targetLanguage.englishName,
            prompt: promptTemplate()
        });

        try {
            await Neutralino.filesystem.writeFile(settingsPath, JSON.stringify(store, null, 2));
            if (!isConnected(JSON.parse(await Neutralino.filesystem.readFile(settingsPath)))) {
                throw new Error(t('error.handyVerify'));
            }
        } catch (error) {
            await Neutralino.filesystem.writeFile(settingsPath, original);
            throw error;
        }
    }

    async function getSqlModule() {
        if (!sqlModulePromise) {
            if (typeof initSqlJs !== 'function') throw new Error(t('error.historyModule'));
            sqlModulePromise = initSqlJs({
                locateFile: function(file) { return '/js/' + file; }
            });
        }
        return sqlModulePromise;
    }

    registerPlugin({
        id: 'handy',

        init: function() {
            var root = joinPath(paths.configRoot, 'com.pais.handy');
            settingsPath = joinPath(root, 'settings_store.json');
            settingsBackup = settingsPath + '.voicebridge.backup';
            historyDb = joinPath(root, 'history.db');
            recordings = joinPath(root, 'recordings');
            candidates = NL_OS === 'Windows'
                ? [
                    joinPath(paths.dataRoot, 'Handy', 'handy.exe'),
                    joinPath('C:\\Program Files', 'Handy', 'handy.exe'),
                    joinPath('C:\\Program Files (x86)', 'Handy', 'handy.exe')
                ]
                : ['/Applications/Handy.app/Contents/MacOS/Handy'];
        },

        /* Handy lives with Voice Translate: it starts hidden with it. */
        start: async function() {
            var store = await readStore();
            if (!store || !store.settings) return;
            if (!preferences.historyKeep) {
                preferences.historyKeep = adoptedKeep(store.settings).id;
                await savePreferences();
            }
            if (isConnected(store) && !await isRunning()) await startHandy(await findHandy());
        },

        /* The silent installer puts Handy in the user's folder; its own first-run window picks the speech model. */
        install: async function(setup) {
            var file = joinPath(paths.appRoot, 'handy', 'handy-setup.exe');
            if (!await exists(file)) await download(setup.url, setup.sha256, file);
            await run(file, setup.args, { timeoutMs: UNPACK_TIMEOUT_MS });
            var handy = await findHandy();
            if (!handy) throw new Error(t('error.handyMissing'));
            await runHandy(handy, [], { background: true });
            var deadline = Date.now() + profile.dictation.onboardingWaitMs;
            while (Date.now() < deadline) {
                var store = await readStore();
                if (store && store.settings && store.settings.onboarding_completed) return;
                await sleep(2000);
            }
        },

        /* A second launch brings up Handy's own window: microphone and speech model live there. */
        openSettings: async function() {
            var handy = await findHandy();
            if (!handy) throw new Error(t('error.handyMissing'));
            await runHandy(handy, [], { background: true });
        },

        installed: async function() {
            return !!await findHandy() && await exists(settingsPath);
        },

        status: async function() {
            var handy = await findHandy();
            var store = null;
            try { store = await readStore(); } catch (_) {}
            var installed = !!handy && !!store;
            var connected = isConnected(store);
            var running = installed && await isRunning();
            var bindings = store && store.settings && store.settings.bindings || {};
            var binding = bindings.transcribe_with_post_process;
            var text = !installed ? 'status.notFound'
                : (!connected ? 'status.setup' : (running ? 'status.ready' : 'status.stopped'));
            return {
                installed: installed,
                connected: connected,
                shortcut: binding && binding.current_binding,
                dictateShortcut: bindings.transcribe && bindings.transcribe.current_binding,
                cards: [{
                    label: 'Handy',
                    text: t(text),
                    ok: connected && running
                }]
            };
        },

        connect: async function() {
            var handy = await findHandy();
            await stopHandy();
            try {
                await patchSettings();
            } finally {
                await startHandy(handy);
            }
        },

        disconnect: async function() {
            if (!isOurs(await readStore())) return;
            var handy = await findHandy();
            var was = await stopHandy();
            try {
                // Read after the stop, so nothing Handy saved meanwhile is lost.
                var store = await readStore();
                if (!isOurs(store)) return;
                store.settings.post_process_enabled = false;
                await Neutralino.filesystem.writeFile(settingsPath, JSON.stringify(store, null, 2));
            } finally {
                if (was) await startHandy(handy);
            }
        },

        toggle: async function(mode) {
            var handy = await findHandy();
            if (!handy) throw new Error(t('error.handyMissing'));
            if (!await isRunning()) {
                await startHandy(handy);
                // The first instance needs its single-instance lock before a second one hands the flag over.
                await sleep(profile.dictation.handyReadyMs);
            }
            await runHandy(handy, [TOGGLE_FLAGS[mode]], { background: true });
        },

        history: async function() {
            if (!await exists(historyDb)) return [];
            var stamp = (await Neutralino.filesystem.getStats(historyDb)).modifiedAt;
            if (stamp === historyStamp) return historyCache;
            var SQL = await getSqlModule();
            var bytes = await Neutralino.filesystem.readBinaryFile(historyDb);
            var database = new SQL.Database(new Uint8Array(bytes));
            var result;
            try {
                result = database.exec(
                    "SELECT timestamp, transcription_text, post_processed_text " +
                    "FROM transcription_history " +
                    "ORDER BY id DESC LIMIT " + Number(profile.dictation.historyShown)
                );
            } finally {
                database.close();
            }
            historyStamp = stamp;
            historyCache = result.length ? result[0].values.map(function(row) {
                var translated = String(row[2] || '').trim();
                var source = String(row[1] || '').trim();
                return {
                    timestamp: row[0],
                    source: source,
                    translated: !!translated,
                    text: translated || source
                };
            }) : [];
            return historyCache;
        },

        /* Handy holds the database open, so it stops for the write. Favorites stay. */
        clearHistory: async function() {
            if (recording) throw new Error(t('error.recordingNow'));
            var SQL = await getSqlModule();
            var handy = await findHandy();
            var was = await stopHandy();
            try {
                var original = await Neutralino.filesystem.readBinaryFile(historyDb);
                var database = new SQL.Database(new Uint8Array(original));
                var files;
                try {
                    files = database.exec('SELECT file_name FROM transcription_history WHERE saved = 0');
                    database.run('DELETE FROM transcription_history WHERE saved = 0');
                    database.run('VACUUM');
                    await Neutralino.filesystem.writeBinaryFile(historyDb, database.export().slice().buffer);
                } catch (error) {
                    await Neutralino.filesystem.writeBinaryFile(historyDb, original);
                    throw error;
                } finally {
                    database.close();
                }
                await Promise.all((files.length ? files[0].values : []).map(function(row) {
                    return Neutralino.filesystem.remove(joinPath(recordings, row[0])).catch(function() {});
                }));
            } finally {
                if (was) await startHandy(handy);
            }
        }
    });
})();

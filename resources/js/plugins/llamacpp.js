/*
 * Translator plugin: llama.cpp serves the model over a local OpenAI-compatible API, closed with a generated key.
 * Requests use fetch because Neutralino.net stalls every native call, as os.execCommand does.
 */
(function() {
    var SERVER_START_TIMEOUT_MS = 120000;
    var DOWNLOAD_TIMEOUT_MS = 3600000;
    var HASH_TIMEOUT_MS = 300000;
    var SERVER_STOP_TIMEOUT_MS = 10000;
    var build;
    var buildRoot;
    var serverBinary;
    var modelRoots;
    var keyFile;
    var server = null;
    var preparing = null;

    function serverUrl(path) {
        return profile.endpoint.replace(/\/v1$/, '') + path;
    }

    function authorized(headers) {
        return Object.assign({ Authorization: 'Bearer ' + plugin.apiKey }, headers);
    }

    /* Web pages can reach 127.0.0.1 too, so the server answers only to the holders of this key. */
    async function loadKey() {
        var key = await readTextIfExists(keyFile);
        if (!key) {
            key = Array.from(crypto.getRandomValues(new Uint8Array(32)), function(byte) {
                return byte.toString(16).padStart(2, '0');
            }).join('');
            if (!await exists(parentPath(keyFile))) await Neutralino.filesystem.createDirectory(parentPath(keyFile));
            await Neutralino.filesystem.writeFile(keyFile, key);
        }
        plugin.apiKey = key;
        // The profile folder may be open to other accounts of this computer.
        if (NL_OS === 'Windows') {
            var restricted = await run('icacls.exe', [keyFile, '/inheritance:r', '/grant:r', await Neutralino.os.getEnv('USERNAME') + ':F'], { ignoreExitCode: true });
            if (restricted.exitCode !== 0) {
                try { await Neutralino.os.showNotification('Voice Translate', t('notice.keyFileOpen'), 'WARNING'); } catch (_) {}
            }
        }
    }

    function defaultModel() {
        return {
            modelKey: profile.model.fileName.replace(/\.gguf$/i, ''),
            path: joinPath(plugin.modelsRoot, profile.model.fileName),
            displayName: profile.model.name,
            recommended: true,
            installed: false
        };
    }

    async function ggufFiles(directory) {
        if (!await exists(directory)) return [];
        var entries = await Neutralino.filesystem.readDirectory(directory, { recursive: true });
        return entries.filter(function(item) {
            return item.type === 'FILE' && /\.gguf$/i.test(item.entry) && !/mmproj|embed/i.test(item.entry);
        });
    }

    async function servedModelPath() {
        try {
            var response = await fetch(serverUrl('/props'), { headers: authorized(), signal: AbortSignal.timeout(1500) });
            return response.ok ? (await response.json()).model_path || null : null;
        } catch (_) {
            return null;
        }
    }

    async function portTaken() {
        try {
            await fetch(serverUrl('/health'), { mode: 'no-cors', signal: AbortSignal.timeout(1500) });
            return true;
        } catch (_) {
            return false;
        }
    }

    async function isServed(model) {
        var served = await servedModelPath();
        return !!served && forwardSlashes(served) === forwardSlashes(model.path);
    }

    async function installServer() {
        showNotice(t('notice.downloadServer'));
        var archive = joinPath(buildRoot, 'llama-server-archive');
        await download(build.url, build.sha256, archive);
        var unpacked = buildRoot + '.tmp';
        if (await exists(unpacked)) await Neutralino.filesystem.remove(unpacked);
        await Neutralino.filesystem.createDirectory(unpacked);
        await run(NL_OS === 'Windows' ? 'tar.exe' : 'tar', ['-xf', archive, '-C', unpacked], { timeoutMs: UNPACK_TIMEOUT_MS });
        await Neutralino.filesystem.remove(buildRoot);
        await Neutralino.filesystem.move(unpacked, buildRoot);
    }

    function confirmModelDownload() {
        return askUser(t('model.downloadTitle'), t('model.downloadText', { model: profile.model.name, license: profile.model.license, url: profile.model.licenseUrl }));
    }

    function serverArgs(model) {
        var custom = String(preferences.serverArgs || '').split(/\s+/).filter(Boolean);
        return [
            '-m', model.path,
            '--alias', profile.model.apiId,
            '-c', String(profile.model.contextLength),
            '-n', String(profile.model.maxOutputTokens),
            '-np', String(profile.model.parallel)
        ].concat(profile.llamaServer.args, plugin.capabilities(model).serverArgs || [], custom, [
            '--host', '127.0.0.1',
            '--port', new URL(profile.endpoint).port,
            '--api-key-file', keyFile
        ]);
    }

    /* Left by a crash of this app: only the process on our port goes, another llama-server stays. */
    async function killLeftoverServer() {
        var port = new URL(profile.endpoint).port;
        if (NL_OS !== 'Windows') {
            var found = await run('lsof', ['-ti', 'tcp:' + port, '-sTCP:LISTEN'], { ignoreExitCode: true });
            var ids = found.stdOut.split(/\s+/).filter(Boolean);
            if (ids.length) await run('kill', ids, { ignoreExitCode: true });
            return;
        }
        var table = await run('netstat.exe', ['-ano', '-p', 'TCP'], { ignoreExitCode: true });
        var listening = new RegExp('127\\.0\\.0\\.1:' + port + '\\s.*LISTENING\\s+(\\d+)');
        var line = table.stdOut.split(/\r?\n/).map(function(row) { return listening.exec(row); }).find(Boolean);
        if (line) await run('taskkill.exe', ['/PID', line[1], '/T', '/F'], { ignoreExitCode: true });
    }

    async function startServer(model) {
        await plugin.stop();
        if (await portTaken()) throw new Error(t('error.portBusy', { port: new URL(profile.endpoint).port }));
        showNotice(t('notice.starting'));
        var started = NL_OS === 'Windows'
            ? await spawn('llama-server.exe', serverArgs(model), { cwd: parentPath(serverBinary) })
            : await spawn(serverBinary, serverArgs(model));
        server = started;
        var deadline = Date.now() + SERVER_START_TIMEOUT_MS;
        while (Date.now() < deadline) {
            if (await isServed(model)) {
                started.exited.then(function() {
                    if (server !== started) return;
                    server = null;
                    plugin.prepare(false, false).catch(function(error) { showNotice(errorText(error), 'error'); });
                });
                return;
            }
            if (started.exitCode !== null) {
                server = null;
                throw new Error(t('error.serverStopped', { details: (started.stdErr || started.stdOut).trim().slice(-300) }));
            }
            await sleep(250);
        }
        await plugin.stop();
        throw new Error(t('error.serverTimeout'));
    }

    async function prepareServer(allowDownload, forceReload) {
        var model = plugin.activeModel();
        if (!forceReload && await isServed(model)) return;
        if (!await exists(serverBinary)) {
            if (!allowDownload) throw new Error(t('error.serverMissing'));
            await installServer();
        }
        if (!model.installed) {
            if (!allowDownload) throw new Error(t('error.modelMissing'));
            if (!await confirmModelDownload()) throw new Error(t('error.downloadCanceled'));
            showNotice(t('notice.downloadModel'));
            await download(profile.model.downloadUrl, profile.model.sha256, model.path);
            await plugin.loadModels();
            model = plugin.activeModel();
        }
        await startServer(model);
    }

    var plugin = {
        id: 'llamacpp',
        models: [],

        init: async function() {
            build = profile.llamaServer.downloads[NL_OS + '-' + NL_ARCH];
            if (!build) throw new Error(t('error.noBuild', { platform: NL_OS + ' ' + NL_ARCH }));
            var appRoot = paths.appRoot;
            buildRoot = joinPath(appRoot, 'llama.cpp', profile.llamaServer.build);
            serverBinary = joinPath(buildRoot, build.binary);
            keyFile = joinPath(appRoot, 'llama.cpp', 'server.key');
            await loadKey();
            plugin.modelsRoot = joinPath(appRoot, 'models');
            modelRoots = [plugin.modelsRoot, joinPath(paths.home, '.lmstudio', 'models')];
            await plugin.loadModels();
        },

        loadModels: async function() {
            var models = [];
            for (var i = 0; i < modelRoots.length; i += 1) {
                (await ggufFiles(modelRoots[i])).forEach(function(file) {
                    var recommended = file.entry === profile.model.fileName;
                    if (models.some(function(item) { return item.modelKey + '.gguf' === file.entry; })) return;
                    models.push({
                        modelKey: file.entry.replace(/\.gguf$/i, ''),
                        path: file.path,
                        displayName: recommended ? profile.model.name : file.entry.replace(/\.gguf$/i, ''),
                        recommended: recommended,
                        installed: true
                    });
                });
            }
            if (!models.some(function(item) { return item.recommended; })) models.unshift(defaultModel());
            plugin.models = models;
        },

        activeModel: function() {
            return plugin.models.find(function(item) {
                return item.path === preferences.selectedModelPath;
            }) || plugin.models.find(function(item) { return item.recommended; });
        },

        capabilities: function(model) {
            var haystack = [model.modelKey, model.displayName].filter(Boolean).join(' ').toLowerCase();
            var rules = Array.isArray(profile.modelRules) ? profile.modelRules : [];
            return rules.find(function(rule) {
                return (rule.match || []).some(function(value) {
                    return haystack.indexOf(String(value).toLowerCase()) >= 0;
                });
            }) || profile.unknownModelPolicy;
        },

        status: async function() {
            var model = plugin.activeModel();
            var installed = await exists(serverBinary);
            var served = await servedModelPath();
            var modelReady = await isServed(model);
            return {
                installed: installed,
                connected: installed && !!model.installed,
                cards: [
                    {
                        label: 'llama.cpp',
                        text: t(served ? 'status.ready' : 'status.stopped'),
                        ok: !!served
                    },
                    {
                        label: t('nav.model'),
                        text: model.installed ? model.displayName : t('status.notInstalled'),
                        ok: modelReady
                    }
                ]
            };
        },

        prepare: function(allowDownload, forceReload) {
            if (preparing && forceReload) {
                return preparing.catch(function() {}).then(function() { return plugin.prepare(allowDownload, true); });
            }
            if (!preparing) {
                preparing = prepareServer(allowDownload, forceReload).finally(function() { preparing = null; });
            }
            return preparing;
        },

        stop: async function() {
            if (!server) {
                if (await servedModelPath()) {
                    await killLeftoverServer();
                    await sleep(500);
                }
                return;
            }
            var running = server;
            server = null;
            await stopProcess(running);
            await withTimeout(running.exited, SERVER_STOP_TIMEOUT_MS, 'llama-server').catch(killLeftoverServer);
        },

        translate: async function(text, overrides) {
            var payload = {
                model: profile.model.apiId,
                messages: [{ role: 'user', content: buildTranslationPrompt(text, overrides) }],
                temperature: 0,
                max_tokens: profile.model.maxOutputTokens
            };
            var response = await fetch(profile.endpoint + '/chat/completions', {
                method: 'POST',
                headers: authorized({ 'Content-Type': 'application/json' }),
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(60000)
            });
            if (!response.ok) throw new Error('llama.cpp HTTP ' + response.status + ': ' + await response.text());
            var body = await response.json();
            var choice = body.choices && body.choices[0];
            var output = choice && choice.message ? choice.message.content : '';
            if (!output) throw new Error(t('error.emptyAnswer'));
            if (choice.finish_reason === 'length') throw new Error(t('error.cutOff'));
            return output.trim();
        }
    };

    registerPlugin(plugin);
})();

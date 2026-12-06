/* Dictation plugin: Hex runs its own transformation; we only hand it the shared prompt as JSON. */
(function() {
    var TRANSFORM_ID = 'voice-translate-twitter';
    var PROMPT_FILE = 'voice-translate.prompt.json';
    var root;
    var configPath;
    var promptPath;
    var settingsPath;

    function promptData() {
        return JSON.stringify({
            enabled: true,
            endpoint: profile.endpoint,
            apiKey: translator().apiKey,
            guard: profile.promptGuard,
            model: profile.model.apiId,
            maxTokens: profile.model.maxOutputTokens,
            prompt: promptTemplate()
        }, null, 2) + '\n';
    }

    /* An open microphone would leave the recording indicator on all the time. */
    function tunedSettings(text) {
        return JSON.stringify(Object.assign(JSON.parse(text), {
            shortcut_mode: preferences.dictationMode === 'tap' ? 'toggle' : 'hold',
            sound_effects: preferences.dictationSounds,
            sound_effect_volume: preferences.dictationVolume / 100 * profile.dictation.hexFullVolume,
            release_microphone_while_idle: true
        }), null, 2) + '\n';
    }

    function isTuned(text) {
        return !text || JSON.stringify(JSON.parse(text)) === JSON.stringify(JSON.parse(tunedSettings(text)));
    }

    function ownsConfig(text) {
        return text === null || text.indexOf(TRANSFORM_ID) >= 0;
    }

    registerPlugin({
        id: 'hex',

        init: function() {
            root = joinPath(paths.home, '.config', 'hex');
            configPath = joinPath(root, 'hex.config.ts');
            promptPath = joinPath(root, PROMPT_FILE);
            settingsPath = joinPath(paths.configRoot, 'hex', 'settings.json');
        },

        installed: function() {
            return exists(root);
        },

        status: async function() {
            var installed = await exists(root);
            var config = installed ? await readTextIfExists(configPath) : null;
            var usesPrompt = !!config && config.indexOf(PROMPT_FILE) >= 0;
            var connected = installed && usesPrompt && await readTextIfExists(promptPath) === promptData()
                && isTuned(await readTextIfExists(settingsPath));
            var text = !installed ? 'status.notFound'
                : (!ownsConfig(config) ? 'status.ownConfig' : (connected ? 'status.ready' : 'status.setup'));
            return {
                installed: installed,
                connected: connected || (installed && !ownsConfig(config)),
                shortcut: NL_OS === 'Windows' ? 'ctrl+space' : null,
                cards: [{
                    label: 'Hex',
                    text: t(text),
                    ok: connected
                }]
            };
        },

        connect: async function() {
            await writeIfChanged(promptPath, promptData());
            var settings = await readTextIfExists(settingsPath);
            if (settings) await writeIfChanged(settingsPath, tunedSettings(settings));
            if (ownsConfig(await readTextIfExists(configPath))) {
                await writeIfChanged(
                    configPath,
                    await Neutralino.resources.readFile('/resources/integrations/hex/hex.config.ts')
                );
            }
        },

        disconnect: async function() {
            var config = await readTextIfExists(configPath);
            if (config === null || config.indexOf(TRANSFORM_ID) < 0) return;
            await writeIfChanged(configPath, await Neutralino.resources.readFile('/resources/integrations/hex/hex.config.ts'));
            await writeIfChanged(promptPath, JSON.stringify({ enabled: false }, null, 2) + '\n');
        }
    });
})();

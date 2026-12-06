/* Indicator plugin: the tray icon shows a recording started with the translate keys, and the adapter plays the signals. */
(function() {
    var plugin = adapterPlugin('indicator');
    var disconnect = plugin.disconnect;
    var start = plugin.start;
    var keys = {};

    function sound(id) {
        var sounds = profile.dictation.soundPresets;
        return sounds.find(function(item) { return item.id === id; }) || sounds[0];
    }

    plugin.extraOptions = function() {
        var dictate = sound(preferences.dictationSound);
        var translate = sound(preferences.translateSound);
        return {
            volume: preferences.dictationSounds ? preferences.dictationVolume : 0,
            start: dictate.start,
            stop: dictate.stop,
            translateStart: translate.start,
            translateStop: translate.stop,
            translateKey: keys.shortcut || '',
            dictateKey: keys.dictateShortcut || ''
        };
    };

    plugin.start = async function() {
        var statuses = await Promise.all(activePlugins('dictation').map(function(item) {
            return item.status().catch(function() { return {}; });
        }));
        keys = statuses.find(function(status) { return status.shortcut; }) || {};
        await start();
        return plugin.configure();
    };

    plugin.onExit = function() {
        return setRecording(false);
    };

    plugin.disconnect = function() {
        plugin.onExit();
        return disconnect();
    };

    registerPlugin(plugin);
})();

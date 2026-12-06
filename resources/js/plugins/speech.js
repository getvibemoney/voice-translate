/* Conversation plugin: the adapter reads each new translation aloud in the target language. */
(function() {
    var plugin = adapterPlugin('speech');

    plugin.say = function(text) {
        return plugin.send('say ' + preferences.targetLanguage + ' ' + plugin.encode(text));
    };

    registerPlugin(plugin);
})();

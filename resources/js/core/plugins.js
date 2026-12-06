/*
 * Plugin registry. A plugin is declared in profile.plugins and implements:
 *   installed()  -> whether the program is on this computer (dictation role)
 *   status()     -> { installed, connected, cards: [{ label, text, ok }] }
 *   connect()    -> applies the current prompt and settings (dictation role)
 *   disconnect() -> stops translating through the program, does nothing if it already does not
 * Optional: init(), start(), toggle(mode), history(), clearHistory(), shortcut.
 * The translator role also implements prepare(), stop(), translate(text) and the model list.
 */
var pluginRegistry = {};
var installedPlugins = {};

function registerPlugin(plugin) {
    pluginRegistry[plugin.id] = plugin;
}

function loadScript(src) {
    return new Promise(function(resolve, reject) {
        var script = document.createElement('script');
        script.src = src;
        script.onload = resolve;
        script.onerror = function() { reject(new Error(t('error.scriptLoad', { file: src }))); };
        document.head.appendChild(script);
    });
}

/* Until the user chooses, the first installed plugin of a role is on and the rest are off. */
function pluginEnabled(manifest) {
    if (!installedPlugins[manifest.id]) return false;
    if (manifest.required) return true;
    if (manifest.mode) return manifest.mode === workMode().id;
    var saved = (preferences.plugins || {})[manifest.id];
    if (saved !== undefined) return saved;
    return manifest === profile.plugins.find(function(item) {
        return item.role === manifest.role && installedPlugins[item.id];
    });
}

async function loadPlugins() {
    var failures = [];
    for (var i = 0; i < profile.plugins.length; i += 1) {
        var manifest = profile.plugins[i];
        try {
            if (!pluginRegistry[manifest.id]) {
                for (var j = 0; j < manifest.scripts.length; j += 1) await loadScript(manifest.scripts[j]);
                if (pluginRegistry[manifest.id].init) await pluginRegistry[manifest.id].init();
            }
            var plugin = pluginRegistry[manifest.id];
            installedPlugins[manifest.id] = !plugin.installed || await plugin.installed();
        } catch (error) {
            delete pluginRegistry[manifest.id];
            delete installedPlugins[manifest.id];
            failures.push(itemName(manifest, 'plugin.name.') + ': ' + errorText(error));
        }
    }
    var enabled = profile.plugins.filter(function(item) {
        return pluginEnabled(item) && pluginRegistry[item.id] && pluginRegistry[item.id].start;
    });
    for (var m = 0; m < enabled.length; m += 1) {
        try {
            await pluginRegistry[enabled[m].id].start();
        } catch (error) {
            failures.push(itemName(enabled[m], 'plugin.name.') + ': ' + errorText(error));
        }
    }
    var disabled = profile.plugins.filter(function(item) {
        return installedPlugins[item.id] && !pluginEnabled(item) && pluginRegistry[item.id].disconnect;
    });
    for (var k = 0; k < disabled.length; k += 1) {
        try {
            await pluginRegistry[disabled[k].id].disconnect();
        } catch (error) {
            failures.push(itemName(disabled[k], 'plugin.name.') + ': ' + errorText(error));
        }
    }
    return failures;
}

/* A mode changes only its own plugins: the rest, the dictation app first of all, keep running. */
function applyModePlugins() {
    return Promise.all(profile.plugins.filter(function(manifest) {
        return manifest.mode && installedPlugins[manifest.id];
    }).map(function(manifest) {
        var plugin = pluginRegistry[manifest.id];
        return pluginEnabled(manifest) ? plugin.start() : plugin.disconnect();
    }));
}

function activePlugins(role) {
    return profile.plugins
        .filter(function(manifest) {
            return pluginEnabled(manifest) && pluginRegistry[manifest.id] && (!role || manifest.role === role);
        })
        .map(function(manifest) { return pluginRegistry[manifest.id]; });
}

function translator() {
    var plugin = activePlugins('translator')[0];
    if (!plugin) throw new Error(t('error.noTranslator'));
    return plugin;
}

/* Tray plugin: a left click opens the window, a right click shows the menu drawn by the adapter. */
(function() {
    var plugin = adapterPlugin('tray');
    var start = plugin.start;
    var disconnect = plugin.disconnect;

    plugin.show = async function(icon, items) {
        var bytes = new Uint8Array(await Neutralino.resources.readBinaryFile(icon));
        await plugin.send('icon ' + btoa(String.fromCharCode.apply(null, bytes)));
        await plugin.send('menu ' + plugin.encode(items.map(function(item) {
            return [item.id || '', (item.isDisabled ? 'd' : '') + (item.isChecked ? 'c' : ''), item.text].join('\t');
        }).join('\n')));
    };

    plugin.extraOptions = function() {
        return { windowTitle: profile.name };
    };

    plugin.onLine = function(parts) {
        if (parts[0] === 'click') showMainWindow();
        if (parts[0] === 'hotkey') changeWorkMode(nextWorkMode());
        if (parts[0] === 'menu') trayCommand(parts[1]);
    };

    plugin.start = async function() {
        await start();
        await plugin.configure();
        trayState = null;
        return updateTray();
    };

    /* A killed program leaves its icon behind until the mouse passes over it. */
    plugin.disconnect = async function() {
        await plugin.send('hide');
        return disconnect();
    };

    registerPlugin(plugin);
})();

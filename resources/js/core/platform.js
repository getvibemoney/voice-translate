/* Platform helpers shared by the core and plugins. */
var SEP = NL_OS === 'Windows' ? '\\' : '/';
var COMMAND_TIMEOUT_MS = 60000;
var OUTPUT_LIMIT = 65536;
var DOWNLOAD_TIMEOUT_MS = 3600000;
var UNPACK_TIMEOUT_MS = 300000;
var trackedProcesses = {};
var messages = {};
var currentLocale = '';

/* Every word of the interface is a key of resources/locales. Values fill {name} marks. */
function t(key, values) {
    return Object.keys(values || {}).reduce(function(text, name) {
        return text.split('{' + name + '}').join(values[name]);
    }, key in messages ? messages[key] : key);
}

/* A proper name stays in the profile, the rest of the names are keys. */
function itemName(item, prefix) {
    return item.name || t(prefix + item.id);
}

/* Until the user chooses, the language follows the system. */
function workMode() {
    return profile.workModes.find(function(mode) { return mode.id === preferences.workMode; }) || profile.workModes[0];
}

function themeName() {
    if (preferences.theme in profile.themes) return preferences.theme;
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

async function loadLocale() {
    var wanted = preferences.locale || navigator.language;
    currentLocale = profile.locales.find(function(code) { return code === wanted; })
        || profile.locales.find(function(code) { return code === wanted.split('-')[0]; })
        || profile.defaultLocale;
    messages = JSON.parse(await Neutralino.resources.readFile('/resources/locales/' + currentLocale + '.json'));
}

function dictationMode(id) {
    return profile.dictation.modes.find(function(mode) { return mode.id === id; }) || profile.dictation.modes[0];
}

function historyOption() {
    var options = profile.dictation.historyOptions;
    return options.find(function(item) { return item.id === preferences.historyKeep; }) || options[0];
}

function joinPath() {
    return Array.prototype.slice.call(arguments)
        .filter(Boolean)
        .map(function(part, index) {
            var value = String(part);
            return index === 0
                ? value.replace(/[\\/]+$/, '')
                : value.replace(/^[\\/]+|[\\/]+$/g, '');
        })
        .join(SEP);
}

function parentPath(path) {
    var index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return path.slice(0, index);
}

function sleep(ms) {
    return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

function errorText(error) {
    if (!error) return t('error.unknown');
    if (typeof error === 'string') return error;
    return [error.code, error.message].filter(Boolean).join(': ') || String(error);
}

/* The command goes through cmd or sh: these characters stay active even inside double quotes. */
function quoteArg(value) {
    var text = String(value);
    var unsafe = NL_OS === 'Windows' ? /[\r\n"%]/ : /[\r\n"$`\\]/;
    if (unsafe.test(text)) throw new Error(t('error.unsafeArgument', { text: text }));
    return NL_OS === 'Windows' && /^[\w.\/:=+-]+$/.test(text) ? text : '"' + text + '"';
}

function withTimeout(promise, ms, message) {
    var timer;
    var timeout = new Promise(function(_, reject) {
        timer = setTimeout(function() { reject(new Error(message)); }, ms);
    });
    return Promise.race([promise, timeout]).finally(function() { clearTimeout(timer); });
}

function forwardSlashes(path) {
    return String(path).replace(/\\/g, '/');
}

/* Neutralino's commandAllowList rejects any command that contains a backslash. */
function commandLine(program, args) {
    var parts = [program].concat(args || []);
    return (NL_OS === 'Windows' ? parts.map(forwardSlashes) : parts).map(quoteArg).join(' ');
}

function trackedProcess(id) {
    if (!trackedProcesses[id]) {
        var child = { id: id, stdOut: '', stdErr: '', exitCode: null };
        child.exited = new Promise(function(resolve) { child.markExited = resolve; });
        trackedProcesses[id] = child;
    }
    return trackedProcesses[id];
}

function onSpawnedProcess(event) {
    var detail = event.detail;
    var child = trackedProcess(detail.id);
    if (detail.action === 'exit') {
        child.exitCode = Number(detail.data);
        child.markExited();
    } else {
        child[detail.action] = (child[detail.action] + detail.data).slice(-OUTPUT_LIMIT);
        if (detail.action === 'stdOut' && child.onOutput) child.onOutput(detail.data);
    }
}

/* os.execCommand stalls every native call, even the window close event, until it ends. Spawned processes do not. */
async function spawn(program, args, options) {
    // cmd looks in the working directory first, so a bare tool name must not resolve next to the portable EXE.
    var cwd = (options && options.cwd) || paths.system;
    var spawnOptions = cwd ? { cwd: cwd } : {};
    var started = await Neutralino.os.spawnProcess(commandLine(program, args), spawnOptions);
    var child = trackedProcess(started.id);
    child.pid = started.pid;
    return child;
}

async function stopProcess(child) {
    if (NL_OS === 'Windows') {
        await run('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { ignoreExitCode: true });
    } else {
        await Neutralino.os.updateSpawnedProcess(child.id, 'exit');
    }
}

/* After the page reloads, the core still runs the helpers the old page started: stop them before starting new ones. */
async function stopOrphans() {
    var orphans = await Neutralino.os.getSpawnedProcesses();
    await Promise.all(orphans.map(stopProcess));
}

/* Spawned children survive app.exit. */
function stopCommands() {
    return Promise.all(Object.keys(trackedProcesses).map(function(id) {
        return trackedProcesses[id].command ? stopProcess(trackedProcesses[id]) : null;
    }));
}

async function run(program, args, options) {
    options = options || {};
    if (options.background) {
        return Neutralino.os.execCommand(commandLine(program, args), options.cwd
            ? { background: true, cwd: options.cwd }
            : { background: true });
    }
    var child = await spawn(program, args, options);
    child.command = true;
    try {
        await withTimeout(child.exited, options.timeoutMs || COMMAND_TIMEOUT_MS, t('error.commandTimeout', { program: program }));
    } catch (error) {
        await stopProcess(child);
        throw error;
    } finally {
        delete trackedProcesses[child.id];
    }
    if (child.exitCode !== 0 && !options.ignoreExitCode) {
        throw new Error((child.stdErr || child.stdOut || t('error.commandFailed')).trim());
    }
    return child;
}

async function sha256(file) {
    var result = NL_OS === 'Windows'
        ? await run('certutil.exe', ['-hashfile', file, 'SHA256'], { timeoutMs: UNPACK_TIMEOUT_MS })
        : await run('shasum', ['-a', '256', file], { timeoutMs: UNPACK_TIMEOUT_MS });
    return (result.stdOut.match(/[0-9a-f]{64}/i) || [''])[0].toLowerCase();
}

/* Every download resumes after a break and is kept only when its checksum matches the profile. */
async function download(url, expectedHash, file) {
    var directory = parentPath(file);
    if (!await exists(directory)) await Neutralino.filesystem.createDirectory(directory);
    var partial = file + '.part';
    await run(NL_OS === 'Windows' ? 'curl.exe' : 'curl', ['-fLsS', '--proto', '=https', '--proto-redir', '=https', '-C', '-', '-o', partial, url], {
        timeoutMs: DOWNLOAD_TIMEOUT_MS
    });
    if (await sha256(partial) !== expectedHash) {
        await Neutralino.filesystem.remove(partial);
        throw new Error(t('error.checksum', { url: url }));
    }
    await Neutralino.filesystem.move(partial, file);
}

/* Links from manifests and the profile open in the browser only when they are https. */
function openLink(url) {
    if (String(url || '').toLowerCase().startsWith('https://')) return Neutralino.os.open(url);
}

async function exists(path) {
    try {
        await Neutralino.filesystem.getStats(path);
        return true;
    } catch (_) {
        return false;
    }
}

async function firstExisting(candidates) {
    for (var i = 0; i < candidates.length; i += 1) {
        if (candidates[i] && await exists(candidates[i])) return candidates[i];
    }
    return null;
}

async function readTextIfExists(path) {
    return await exists(path) ? Neutralino.filesystem.readFile(path) : null;
}

async function writeIfChanged(path, text) {
    if (await readTextIfExists(path) === text) return false;
    await Neutralino.filesystem.writeFile(path, text);
    return true;
}

async function buildPaths() {
    var home = await Neutralino.os.getEnv(NL_OS === 'Windows' ? 'USERPROFILE' : 'HOME');
    var configRoot = NL_OS === 'Windows'
        ? await Neutralino.os.getEnv('APPDATA')
        : joinPath(home, 'Library', 'Application Support');
    var dataRoot = NL_OS === 'Windows'
        ? await Neutralino.os.getEnv('LOCALAPPDATA')
        : configRoot;
    var appRoot = joinPath(configRoot, 'local.voicebridge.app');
    return {
        home: home,
        configRoot: configRoot,
        dataRoot: dataRoot,
        appRoot: appRoot,
        logs: joinPath(appRoot, 'logs'),
        system: NL_OS === 'Windows' ? joinPath(await Neutralino.os.getEnv('windir'), 'System32') : '',
        autostartReg: String(NL_DATAPATH).replace(/[\\/]+$/, '') + '/voicebridge-autostart.reg',
        launchAgent: joinPath(home, 'Library', 'LaunchAgents', 'local.voicebridge.app.plist')
    };
}

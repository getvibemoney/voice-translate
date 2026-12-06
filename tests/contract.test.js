const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const resource = (file) => path.join(root, 'resources', file);
const profile = JSON.parse(fs.readFileSync(resource('profiles/voice-translate.json'), 'utf8'));

test('every word of the interface is a locale key, in every language', () => {
    const read = (file) => fs.readFileSync(file, 'utf8');
    const scripts = ['js/app.js', 'js/ui.js', ...['core', 'plugins'].flatMap((folder) => fs.readdirSync(resource('js/' + folder)).map((file) => `js/${folder}/${file}`))];
    const code = scripts.map((file) => read(resource(file))).join('\n');
    const html = read(resource('index.html'));
    assert.doesNotMatch(code + html, /\p{Script=Cyrillic}/u);
    assert.doesNotMatch(read(resource('compact.css')), /#[0-9a-f]{3,8}\b|rgba?\(/i);

    const named = (items, prefix) => items.filter((item) => !item.name).map((item) => prefix + item.id);
    const modes = profile.dictation.modes.flatMap((mode) => ['name', 'hint', 'description'].map((kind) => `mode.${kind}.${mode.id}`));
    const used = new Set([
        ...[...code.matchAll(/\bt\('([\w.]+\w)'/g)].map((match) => match[1]),
        ...[...code.matchAll(/'((?:status|tray)\.\w+)'/g)].map((match) => match[1]),
        ...[...html.matchAll(/data-(?:t|t-aria|help)="([\w.]+)"/g)].map((match) => match[1]),
        ...Object.values(profile.selection.labels), ...Object.values(profile.ocr.labels), ...Object.values(profile.audit.labels),
        'selection.tooLong', 'ocr.tooLong', ...modes, 'theme.system', ...Object.keys(profile.themes).map((id) => 'theme.' + id),
        ...profile.links.map((link) => 'app.link.' + link.id), ...named(profile.workModes, 'workMode.name.'),
        ...profile.workModes.map((mode) => 'workMode.help.' + mode.id),
        ...profile.plugins.filter((plugin) => profile[plugin.id]?.options?.hotkey).map((plugin) => 'help.' + plugin.id),
        ...JSON.parse(read(resource('news.json'))).features.flatMap((feature) => ['feature.name.' + feature.id, 'feature.text.' + feature.id]),
        ...named(profile.dictation.soundPresets, 'sound.'), ...named(profile.dictation.historyOptions, 'history.option.'),
        ...named(profile.stylePresets, 'style.'), ...named(profile.plugins, 'plugin.name.'),
        ...profile.plugins.filter((plugin) => !plugin.required && !plugin.mode).map((plugin) => 'plugin.hint.' + plugin.id)
    ]);
    const english = JSON.parse(read(resource('locales/en.json')));
    assert.deepStrictEqual(Object.keys(english).sort(), [...used].sort());
    const values = Object.values(english);
    assert.deepStrictEqual(values.filter((value, index) => values.indexOf(value) !== index), []);

    const marks = (text) => (text.match(/\{\w+\}/g) || []).sort();
    assert.deepStrictEqual(fs.readdirSync(resource('locales')).sort(), profile.locales.map((code) => code + '.json').sort());
    for (const code of profile.locales) {
        const locale = JSON.parse(read(resource(`locales/${code}.json`)));
        assert.deepStrictEqual(Object.keys(locale), Object.keys(english), code);
        for (const key of Object.keys(english)) assert.deepStrictEqual(marks(locale[key]), marks(english[key]), `${code} ${key}`);
    }
});

test('every colour and main size of the interface comes from the profile', () => {
    const css = fs.readFileSync(resource('compact.css'), 'utf8');
    assert.deepStrictEqual(css.match(/#[0-9a-f]{3,8}\b|rgba?\(|font-size: \d|border-radius: (?!999px|50%)\d/gi) || [], []);
    for (const token of new Set(css.match(/var\(--[a-zA-Z-]+/g).map((item) => item.slice(6)))) {
        assert.ok(token in profile.design || token in profile.themes.light || /^(hairline|lift|float|active|count|tail)$/.test(token), token);
    }
});

test('a failed Handy update keeps its settings and restarts it', async () => {
    const original = JSON.stringify({ settings: { post_process_providers: [{ id: 'custom', base_url: 'old' }] } });
    const settingsPath = String.raw`C:\roaming\com.pais.handy\settings_store.json`;
    const files = { [settingsPath]: original, [String.raw`C:\local\Handy\handy.exe`]: '' };
    const commands = [];
    let failNextWrite = true;
    const context = {
        NL_OS: 'Windows',
        setTimeout: (callback) => setImmediate(callback),
        clearTimeout() {},
        console,
        Neutralino: {
            filesystem: {
                getStats: async (file) => { if (!(file in files)) throw new Error('missing'); },
                readFile: async (file) => files[file],
                copy: async (from, to) => { files[to] = files[from]; },
                writeFile: async (file, data) => {
                    assert.strictEqual(typeof data, 'string');
                    if (failNextWrite) {
                        failNextWrite = false;
                        files[file] = 'partial';
                        throw new Error('disk full');
                    }
                    files[file] = data;
                }
            },
            os: {
                execCommand: async (command) => { commands.push(command); return { exitCode: 0, stdOut: '' }; },
                spawnProcess: async (command) => {
                    commands.push(command);
                    const id = commands.length;
                    setImmediate(() => context.onSpawnedProcess({ detail: { id, action: 'exit', data: 0 } }));
                    return { id, pid: id };
                }
            }
        }
    };
    vm.createContext(context);
    ['js/core/platform.js', 'js/core/prompt.js', 'js/core/plugins.js', 'js/core/adapter.js', 'js/plugins/handy.js', 'js/plugins/llamacpp.js', 'js/plugins/selection.js', 'js/plugins/ocr.js', 'js/plugins/hex.js'].forEach((file) => {
        vm.runInContext(fs.readFileSync(resource(file), 'utf8'), context);
    });
    context.loadedProfile = profile;
    context.testPaths = { configRoot: String.raw`C:\roaming`, dataRoot: String.raw`C:\local`, appRoot: String.raw`C:\roaming\app` };
    vm.runInContext(`
        var profile = loadedProfile;
        var preferences = { sourceLanguage: 'ru', targetLanguage: 'en', styleId: profile.defaultStyle, dictationMode: 'tap' };
        var paths = testPaths;
        pluginRegistry.handy.init();
    `, context);

    context.translator = () => ({ apiKey: undefined });
    await assert.rejects(vm.runInContext('pluginRegistry.handy.connect()', context), /disk full/);

    assert.strictEqual(files[settingsPath], original);
    assert.ok(commands.some((command) => command.includes('--start-hidden')));

    // Handy 0.10 drops push_to_talk and older versions drop shortcut_activation: both must stay connected.
    await vm.runInContext('pluginRegistry.handy.connect()', context);
    const patched = JSON.parse(files[settingsPath]);
    assert.strictEqual(patched.settings.shortcut_activation, 'hold_or_toggle');
    const status = () => vm.runInContext('pluginRegistry.handy.status()', context);
    for (const dropped of ['push_to_talk', 'shortcut_activation']) {
        const copy = JSON.parse(files[settingsPath]);
        delete copy.settings[dropped];
        if (dropped === 'shortcut_activation') delete copy.settings.hold_threshold_ms;
        const saved = files[settingsPath];
        files[settingsPath] = JSON.stringify(copy);
        assert.ok((await status()).connected, dropped);
        files[settingsPath] = saved;
    }
});

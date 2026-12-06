// Scores every style preset on the running llama.cpp server: node scripts/eval-prompt.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const resources = path.join(__dirname, '..', 'resources');
const profile = JSON.parse(fs.readFileSync(path.join(resources, 'profiles/voice-translate.json'), 'utf8'));
const context = { profile, preferences: { sourceLanguage: 'ru', targetLanguage: 'en' } };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(resources, 'js/core/prompt.js'), 'utf8'), context);

const phrases = [
    ['18:30', 'В пятницу в 18:30 мы выпустим версию 2.4. Подробности у @localdev #opensource.'],
    ['21:15', 'Созвон перенесли на 21:15, напомни всем.'],
    ['14:00', 'Дедлайн в понедельник в 14:00, цена 1500 рублей.'],
    ['13:20', 'Обед сегодня в 13:20, не опаздывай.'],
    ['22:40', 'Стрим начнётся в 22:40, ссылка будет в профиле.'],
    ['19:00', 'Концерт в субботу в 19:00, билеты по 2500 рублей.'],
    ['23:59', 'Заявки принимаем до 23:59 тридцать первого числа.'],
    ['16:45', 'Магазин закрывается в 16:45 в воскресенье.'],
    ['10:05', 'Выкатили фикс в прод в 10:05, откатывать ничего не пришлось, CI зелёный.'],
    ['17:40', 'Нашёл утечку памяти в воркере, в 17:40 залью пулреквест с фиксом.']
];

async function translate(content) {
    const response = await fetch(`${profile.endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.VOICE_TRANSLATE_KEY}` },
        body: JSON.stringify({ model: profile.model.apiId, max_tokens: profile.model.maxOutputTokens, messages: [{ role: 'user', content }] })
    });
    const body = await response.json();
    return body.choices ? body.choices[0].message.content.trim() : 'ENGINE ERROR';
}

(async () => {
    for (const preset of profile.stylePresets) {
        context.preferences.styleId = preset.id;
        const outputs = [];
        let passed = 0;
        for (const [time, text] of phrases) {
            const output = await translate(vm.runInContext('buildTranslationPrompt', context)(text));
            outputs.push(output);
            if (output.includes(time) && !/\b[AP]\.?M\b/i.test(output)) passed += 1;
            else console.log(`  FAIL ${preset.id}: ${output.slice(0, 100)}`);
        }
        console.log(`${preset.id}: ${passed}/${phrases.length}`);
        console.log(`  e.g. ${outputs[outputs.length - 1]}`);
        console.log(`  e.g. ${outputs[outputs.length - 2]}`);
    }
})();

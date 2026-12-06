/* The translation prompt is composed here and nowhere else: every plugin receives this text. */
function languageInfo(code) {
    if (code === 'auto') {
        return { code: 'auto', englishName: 'automatically detected language' };
    }
    return profile.languages.find(function(item) { return item.code === code; })
        || profile.languages[0];
}

function stylePreset(id) {
    return profile.stylePresets.find(function(item) { return item.id === id; })
        || profile.stylePresets[0];
}

function styleInstruction(id) {
    var preset = stylePreset(id);
    var override = (preferences.styleOverrides || {})[preset.id];
    return override === undefined ? preset.instruction : override;
}

function replaceToken(text, token, value) {
    return String(text).split('$' + '{' + token + '}').join(String(value));
}

function buildTranslationPrompt(output, overrides) {
    var settings = Object.assign({}, preferences, overrides);
    var source = languageInfo(settings.sourceLanguage);
    var target = languageInfo(settings.targetLanguage);
    var content = profile.translationPrompt;
    content = replaceToken(content, 'styleInstruction', styleInstruction(settings.styleId));
    content = replaceToken(content, 'sourceLanguageName', source.englishName);
    content = replaceToken(content, 'sourceLanguageCode', source.code);
    content = replaceToken(content, 'targetLanguageName', target.englishName);
    content = replaceToken(content, 'targetLanguageCode', target.code);
    return replaceToken(content, 'output', withoutDelimiters(String(output)));
}

/* One pass would let <</transcript>/transcript> leave a delimiter behind. */
function withoutDelimiters(text) {
    var clean = text.replace(new RegExp(profile.promptGuard, 'gi'), '');
    return clean === text ? text : withoutDelimiters(clean);
}

function promptTemplate() {
    return buildTranslationPrompt('$' + '{output}');
}

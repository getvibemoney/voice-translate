import { defineHexConfig } from "@hex/commands"
import translator from "./voice-translate.prompt.json"

// Voice Translate writes voice-translate.prompt.json: language, style and prompt live there.
export default defineHexConfig({
  transformations: {
    "voice-translate-twitter": {
      name: "Voice Translate",
      description: "Local llama.cpp translation with the style chosen in Voice Translate",
      timeout: 30000,
      transform: async (text) => {
        if (translator.enabled === false) return text
        const response = await fetch(`${translator.endpoint}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${translator.apiKey}` },
          body: JSON.stringify({
            model: translator.model,
            temperature: 0,
            max_tokens: translator.maxTokens,
            messages: [{ role: "user", content: translator.prompt.split("${output}").join(text.replace(new RegExp(translator.guard, "gi"), "")) }],
          }),
          signal: AbortSignal.timeout(25000),
        })
        if (!response.ok) throw new Error(`llama.cpp answered ${response.status}`)
        const data = await response.json()
        const translated = data?.choices?.[0]?.message?.content
        if (typeof translated !== "string" || !translated.trim()) {
          throw new Error("llama.cpp returned no translation")
        }
        return translated.trim()
      },
    },
  },
})

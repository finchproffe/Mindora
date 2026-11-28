import Anthropic from "@anthropic-ai/sdk";

// AI features use the person's own Anthropic API key, entered in Settings and
// kept only in this browser. Requests go straight from the browser to the
// Anthropic API; Mindora has no server in between.

function client(apiKey: string) {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

function textOf(content: Anthropic.Beta.Messages.BetaContentBlock[]) {
  return content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

function stripFence(text: string, lang: string) {
  const m = text.match(new RegExp("```(?:" + lang + ")?\\s*\\n([\\s\\S]*?)```", "i"));
  return (m ? m[1] : text).trim();
}

function explain(e: unknown): Error {
  if (e instanceof Anthropic.AuthenticationError) return new Error("Неверный API-ключ (401). Проверьте ключ в настройках.");
  if (e instanceof Anthropic.RateLimitError) return new Error("Слишком много запросов (429). Попробуйте позже.");
  if (e instanceof Anthropic.APIConnectionError) return new Error("Нет соединения с API Anthropic.");
  if (e instanceof Anthropic.APIError) return new Error(e.message);
  return e instanceof Error ? e : new Error(String(e));
}

const MERMAID_SYSTEM = `You turn a description into a Mermaid diagram.
Reply with Mermaid code only, inside one \`\`\`mermaid fenced block, and nothing else.
Prefer flowchart (graph TD / LR), sequenceDiagram or classDiagram, which render best.
Keep labels short. Write labels in the same language as the description.
Quote labels that contain punctuation, e.g. A["Label (x)"].`;

export async function textToMermaid(apiKey: string, model: string, prompt: string): Promise<string> {
  try {
    const res = await client(apiKey).beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      system: MERMAID_SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    if (res.stop_reason === "refusal") throw new Error("Модель отказалась выполнять этот запрос.");
    const code = stripFence(textOf(res.content), "mermaid");
    if (!code) throw new Error("Пустой ответ модели.");
    return code;
  } catch (e) {
    throw explain(e);
  }
}

const HTML_SYSTEM = `You turn a hand-drawn wireframe into a working single-file web page.
Reply with one complete HTML document (inline CSS and JS, no external files except
fonts or CDN libraries if really needed) inside one \`\`\`html fenced block, and nothing else.
Follow the layout of the sketch closely; text in the sketch is real content.
Make it look clean and modern, and make interactive parts work.`;

export async function wireframeToHtml(
  apiKey: string,
  model: string,
  pngDataUrl: string,
  texts: string,
): Promise<string> {
  const base64 = pngDataUrl.replace(/^data:image\/png;base64,/, "");
  try {
    const stream = client(apiKey).beta.messages.stream({
      model,
      max_tokens: 64000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium" },
      system: HTML_SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
            {
              type: "text",
              text: texts
                ? `Build this wireframe. Text found in the sketch:\n${texts}`
                : "Build this wireframe.",
            },
          ],
        },
      ],
    });
    const res = await stream.finalMessage();
    if (res.stop_reason === "refusal") throw new Error("Модель отказалась выполнять этот запрос.");
    const html = stripFence(textOf(res.content), "html");
    if (!html) throw new Error("Пустой ответ модели.");
    return html;
  } catch (e) {
    throw explain(e);
  }
}

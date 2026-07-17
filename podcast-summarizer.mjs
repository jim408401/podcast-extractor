#!/usr/bin/env node

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const DEFAULT_SITE_URL = "https://whatmkreallysaid.com/";
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434/";
export const DEFAULT_MODEL = "gemma4:e4b";

const USER_AGENT = "gooaye-podcast-summarizer/1.0";
const execFileAsync = promisify(execFile);

function usage() {
  return `股癌 Podcast 摘要工具

用法：
  node podcast-summarizer.mjs [選項]

選項：
  --episode <集數>       摘要指定集數；省略時自動選最新一集
  --model <名稱>         Ollama 模型（預設：${DEFAULT_MODEL}）
  --ollama-url <URL>     Ollama API（預設：${DEFAULT_OLLAMA_URL}）
  --site-url <URL>       逐字稿網站（預設：${DEFAULT_SITE_URL}）
  --output <路徑>        輸出檔案；預設 summaries/EP<集數>.md
  --no-save              只印到終端，不寫入檔案
  --chunk-chars <字數>   每段逐字稿大小（預設：12000）
  --timeout <秒>         單次 HTTP 請求逾時（預設：600）
  -h, --help             顯示說明
`;
}

export function parseArgs(argv) {
  const options = {
    episode: null,
    model: DEFAULT_MODEL,
    ollamaUrl: DEFAULT_OLLAMA_URL,
    siteUrl: DEFAULT_SITE_URL,
    output: null,
    save: true,
    chunkChars: 12_000,
    timeoutMs: 600_000,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} 缺少參數`);
      i += 1;
      return argv[i];
    };

    switch (arg) {
      case "--episode":
        options.episode = Number.parseInt(next().replace(/^EP/i, ""), 10);
        break;
      case "--model":
        options.model = next();
        break;
      case "--ollama-url":
        options.ollamaUrl = next();
        break;
      case "--site-url":
        options.siteUrl = next();
        break;
      case "--output":
        options.output = next();
        break;
      case "--chunk-chars":
        options.chunkChars = Number.parseInt(next(), 10);
        break;
      case "--timeout":
        options.timeoutMs = Number.parseFloat(next()) * 1000;
        break;
      case "--no-save":
        options.save = false;
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        throw new Error(`未知參數：${arg}`);
    }
  }

  if (options.episode !== null && (!Number.isInteger(options.episode) || options.episode < 1)) {
    throw new Error("--episode 必須是正整數");
  }
  if (!Number.isInteger(options.chunkChars) || options.chunkChars < 2_000) {
    throw new Error("--chunk-chars 必須是至少 2000 的整數");
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new Error("--timeout 必須大於 0");
  }

  options.siteUrl = ensureTrailingSlash(options.siteUrl);
  options.ollamaUrl = ensureTrailingSlash(options.ollamaUrl);
  return options;
}

function ensureTrailingSlash(value) {
  return value.endsWith("/") ? value : `${value}/`;
}

async function request(url, { timeoutMs, method = "GET", body, headers = {} } = {}) {
  const parsedUrl = url instanceof URL ? url : new URL(url);
  const isLocalhost = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsedUrl.hostname);
  // Windows PowerShell follows the same system network path as Invoke-WebRequest.
  // This also works in managed environments where Node's direct external sockets
  // are blocked, while Ollama POST requests still use native fetch on localhost.
  if (process.platform === "win32" && method === "GET" && !isLocalhost) {
    return requestWithPowerShell(parsedUrl, timeoutMs ?? 30_000);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? 30_000);
  try {
    const response = await fetch(url, {
      method,
      body,
      signal: controller.signal,
      headers: { "User-Agent": USER_AGENT, ...headers },
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`HTTP ${response.status} ${response.statusText}：${url}\n${detail}`);
    }
    return response;
  } catch (error) {
    if (error.name === "AbortError") throw new Error(`請求逾時：${url}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function requestWithPowerShell(url, timeoutMs) {
  const timeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  const script = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "$OutputEncoding=[Console]::OutputEncoding",
    "$r=Invoke-WebRequest -UseBasicParsing -Uri $env:PODSUM_REQUEST_URL -TimeoutSec ([int]$env:PODSUM_TIMEOUT_SECONDS)",
    "[Console]::Out.Write($r.Content)",
  ].join("; ");
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        timeout: timeoutMs + 5_000,
        maxBuffer: 10 * 1024 * 1024,
        env: {
          ...process.env,
          PODSUM_REQUEST_URL: url.toString(),
          PODSUM_TIMEOUT_SECONDS: String(timeoutSeconds),
        },
      },
    );
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => stdout,
      json: async () => JSON.parse(stdout),
    };
  } catch (error) {
    const detail = (error.stderr || error.message || String(error)).trim();
    throw new Error(`Windows HTTP 請求失敗：${url}\n${detail}`);
  }
}

export async function fetchEpisodes(siteUrl, timeoutMs = 30_000) {
  const response = await request(new URL("episodes.json", siteUrl), { timeoutMs });
  const episodes = await response.json();
  if (!Array.isArray(episodes) || episodes.length === 0) {
    throw new Error("episodes.json 沒有可用的集數資料");
  }
  return episodes;
}

export function selectEpisode(episodes, requestedNumber = null) {
  const valid = episodes.filter(
    (episode) => Number.isFinite(Number(episode.number)) && typeof episode.filename === "string",
  );
  const selected = requestedNumber === null
    ? valid.reduce((latest, episode) =>
        latest === null || Number(episode.number) > Number(latest.number) ? episode : latest,
      null)
    : valid.find((episode) => Number(episode.number) === requestedNumber);

  if (!selected) {
    throw new Error(requestedNumber === null ? "找不到最新集數" : `找不到 EP${requestedNumber}`);
  }
  return selected;
}

export async function fetchTranscript(siteUrl, episode, timeoutMs = 30_000) {
  const url = new URL(`episodes/${encodeURIComponent(episode.filename)}`, siteUrl);
  const response = await request(url, {
    timeoutMs,
    headers: { Accept: "text/markdown, text/plain" },
  });
  const transcript = await response.text();
  if (transcript.trim().length < 100) throw new Error("下載到的逐字稿內容異常短");
  return { transcript, url: url.toString() };
}

export function chunkTranscript(text, maxChars = 12_000) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const paragraphs = normalized.split(/\n\n+/);
  const chunks = [];
  let current = "";

  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      flush();
      for (let start = 0; start < paragraph.length; start += maxChars) {
        chunks.push(paragraph.slice(start, start + maxChars).trim());
      }
      continue;
    }
    const candidate = current ? `${current}\n\n${paragraph}` : paragraph;
    if (candidate.length > maxChars) flush();
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  flush();
  return chunks;
}

export async function assertOllamaModel(ollamaUrl, model, timeoutMs = 10_000) {
  let response;
  try {
    response = await request(new URL("api/tags", ollamaUrl), { timeoutMs });
  } catch (error) {
    throw new Error(`無法連線 Ollama（${ollamaUrl}）。請確認 Ollama 已啟動。\n${error.message}`);
  }
  const data = await response.json();
  const names = (data.models ?? []).flatMap((item) => [item.name, item.model]).filter(Boolean);
  if (!names.includes(model)) {
    throw new Error(`Ollama 找不到模型 ${model}。目前模型：${names.join(", ") || "無"}`);
  }
}

export async function chatWithOllama({ ollamaUrl, model, messages, timeoutMs }) {
  const response = await request(new URL("api/chat", ollamaUrl), {
    timeoutMs,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      think: false,
      options: { temperature: 0.1, num_ctx: 32_768, num_predict: 1_000 },
    }),
  });
  const data = await response.json();
  const content = data.message?.content?.trim();
  if (!content) throw new Error(`Ollama 未回傳摘要內容：${JSON.stringify(data).slice(0, 500)}`);
  return content;
}

export const SYSTEM_PROMPT = `你是台灣財經 Podcast 的產業研究編輯。請使用繁體中文，只擷取逐字稿中的產業相關資訊。
規則：
1. 只保留：產業趨勢、公司策略、產品與技術、供需、價格、庫存、產能、稼動率、交期、財務變化、估值、供應鏈、算力與市場資金輪動。
2. 一律排除：贊助與廣告、優惠碼、主持人生活與健康、家庭、旅遊、宗教、許願、祝福、笑話、遊戲、酒、咖啡，以及與產業無關的聽眾 Q&A。
3. 不得補充逐字稿未提及的事實、數字、因果、評價或投資建議。
4. 必須保留公司、產業、產品、技術、數字，以及「可能、推測、預期、未必、不確定」等原始語氣。
5. 清楚區分已發生事件、主持人觀察與主持人推測；不得把推測改寫成事實。
6. 股價表現只在能說明產業、估值或資金輪動時保留，不提供買賣建議。
7. 保留逐字稿原有術語；不得自行增加英文翻譯、縮寫或術語對照。逐字稿可能有辨識錯字，無法確認時省略，不得自行猜測。
8. 嚴格區分「價格下降」「價格仍上漲但漲幅收斂」「年增率因高基期收斂」，不得混為一談。`;

export function buildChunkPrompt({ episode, chunk, index, total }) {
  return `節目：EP${episode.number} ${episode.title ?? episode.display_title ?? ""}
這是逐字稿第 ${index + 1}/${total} 段。

只擷取本段的產業候選資訊，整理成 5–12 點：
- 每點標示「已發生／觀察／推測」其中之一。
- 保留重要數字、公司、技術、供需、價格與條件。
- 先辨識本段所有不同產業主題，再各自保留至少一點，避免被單一熱門主題排擠。
- 不要自行翻譯術語；例如原文只有「導線架」時，不得擅自附加英文名稱。
- 不得摘要贊助、生活話題或非產業 Q&A，即使它們位於段落開頭或節目標題。
- 若本段完全沒有產業相關內容，只輸出 NO_INDUSTRY_CONTENT。
- 不要寫開場白或結語。

${chunk}`;
}

export function buildFinalPrompt({ episode, sourceUrl, dateLine, combined }) {
  return `請將下列產業候選資訊交叉檢查、去重，整合成只含產業內容的 Markdown 摘要。

編輯要求：
- 依逐字稿的實質篇幅與重要性排序，不得因資訊出現在第一段就提高權重。
- 同一主題的事實、觀察與推測合併呈現，但保留原本的不確定語氣與成立條件。
- 「單價可能下降、總支出未必下降」之類的敘述不得改寫成「總價將上升」。
- 「仍在漲價但漲幅收斂」不得改寫成「價格下降」或只留下「報價收斂」。
- 輸出前列出候選資料中的不同產業主題並逐一覆核，確保每個實質主題至少出現一次。
- 沿用候選資料中的術語，不得自行附加英文翻譯或創造原文沒有的名詞。
- 不得出現贊助、生活、健康、家庭、宗教、許願或一般聽眾問答。
- 不得加入逐字稿之外的產業知識、判斷或買賣建議。

請嚴格使用此格式：
# EP${episode.number} ${episode.title ?? episode.display_title ?? ""}｜產業摘要

${dateLine}
來源：[逐字稿](${sourceUrl})

## 一句話產業總結
一個段落，最多 100 個中文字，只概括最重要的產業主軸。

## 核心產業重點
- 5–10 點，每點 1–2 句；合併重複內容並依重要性排列。

## 公司與供應鏈
- 依公司或產業鏈環節分點，說明逐字稿提及的策略、供需、價格、產能或影響；沒有則寫「本集無明確內容」。

## 不確定性與觀察條件
- 只列主持人明確提及的條件、推測、風險或尚未確認事項；沒有則寫「本集無明確內容」。

${combined}`;
}

export async function summarizeTranscript({ episode, transcript, sourceUrl, options, onProgress = () => {} }) {
  const chunks = chunkTranscript(transcript, options.chunkChars);
  const partials = [];

  for (let i = 0; i < chunks.length; i += 1) {
    onProgress(`正在摘要第 ${i + 1}/${chunks.length} 段…`);
    const content = await chatWithOllama({
      ollamaUrl: options.ollamaUrl,
      model: options.model,
      timeoutMs: options.timeoutMs,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: buildChunkPrompt({
            episode,
            chunk: chunks[i],
            index: i,
            total: chunks.length,
          }),
        },
      ],
    });
    partials.push(content);
  }

  onProgress("正在整合產業重點…");
  const dateLine = episode.date ? `日期：${episode.date}` : "";
  const industryPartials = partials.filter(
    (text) => !/^NO_INDUSTRY_CONTENT[。.!]?$/i.test(text.trim()),
  );
  if (industryPartials.length === 0) {
    return `# EP${episode.number} ${episode.title ?? episode.display_title ?? ""}｜產業摘要

${dateLine}
來源：[逐字稿](${sourceUrl})

## 一句話產業總結
本集無明確產業內容。

## 核心產業重點
- 本集無明確內容。

## 公司與供應鏈
- 本集無明確內容。

## 不確定性與觀察條件
- 本集無明確內容。`;
  }
  const combined = industryPartials
    .map((text, index) => `【產業候選資料 ${index + 1}】\n${text}`)
    .join("\n\n");
  return chatWithOllama({
    ollamaUrl: options.ollamaUrl,
    model: options.model,
    timeoutMs: options.timeoutMs,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content: buildFinalPrompt({ episode, sourceUrl, dateLine, combined }),
      },
    ],
  });
}

export async function run(options, io = console) {
  io.error("正在取得集數清單…");
  const episodes = await fetchEpisodes(options.siteUrl, Math.min(options.timeoutMs, 60_000));
  const episode = selectEpisode(episodes, options.episode);
  io.error(`找到 EP${episode.number}：${episode.title ?? episode.display_title ?? episode.filename}`);

  const { transcript, url: sourceUrl } = await fetchTranscript(
    options.siteUrl,
    episode,
    Math.min(options.timeoutMs, 60_000),
  );
  io.error(`逐字稿 ${transcript.length.toLocaleString("zh-TW")} 字元`);
  io.error(`檢查 Ollama 模型 ${options.model}…`);
  await assertOllamaModel(options.ollamaUrl, options.model, Math.min(options.timeoutMs, 15_000));

  const summary = await summarizeTranscript({
    episode,
    transcript,
    sourceUrl,
    options,
    onProgress: (message) => io.error(message),
  });

  let outputPath = null;
  if (options.save) {
    outputPath = path.resolve(options.output ?? path.join("summaries", `EP${episode.number}.md`));
    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${summary.trim()}\n`, "utf8");
    io.error(`已儲存：${outputPath}`);
  }
  io.log(summary);
  return { episode, summary, outputPath, sourceUrl };
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(usage());
      return;
    }
    await run(options);
  } catch (error) {
    process.stderr.write(`錯誤：${error.message}\n`);
    process.exitCode = 1;
  }
}

const isEntryPoint = process.argv[1]
  && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isEntryPoint) await main();

import test from "node:test";
import assert from "node:assert/strict";

import {
  SYSTEM_PROMPT,
  buildChunkPrompt,
  buildFinalPrompt,
  chunkTranscript,
  parseArgs,
  selectEpisode,
} from "./podcast-summarizer.mjs";

test("selectEpisode selects the greatest episode number regardless of input order", () => {
  const episodes = [
    { number: 10, filename: "EP10.md" },
    { number: 12, filename: "EP12.md" },
    { number: 11, filename: "EP11.md" },
  ];
  assert.equal(selectEpisode(episodes).number, 12);
  assert.equal(selectEpisode(episodes, 10).filename, "EP10.md");
});

test("selectEpisode reports an unknown requested episode", () => {
  assert.throws(() => selectEpisode([{ number: 1, filename: "EP1.md" }], 99), /找不到 EP99/);
});

test("chunkTranscript keeps every character while respecting paragraph boundaries", () => {
  const text = `${"甲".repeat(1_200)}\n\n${"乙".repeat(1_200)}\n\n${"丙".repeat(1_200)}`;
  const chunks = chunkTranscript(text, 2_000);
  assert.equal(chunks.length, 3);
  assert.equal(chunks.join("\n\n"), text);
  assert.ok(chunks.every((chunk) => chunk.length <= 2_000));
});

test("parseArgs applies defaults and accepts EP-prefixed values", () => {
  const options = parseArgs(["--episode", "EP678", "--no-save", "--timeout", "30"]);
  assert.equal(options.episode, 678);
  assert.equal(options.model, "gemma4:e4b");
  assert.equal(options.save, false);
  assert.equal(options.timeoutMs, 30_000);
});

test("parseArgs normalizes base URLs", () => {
  const options = parseArgs(["--site-url", "https://example.com", "--ollama-url", "http://localhost:11434"]);
  assert.equal(options.siteUrl, "https://example.com/");
  assert.equal(options.ollamaUrl, "http://localhost:11434/");
});

test("industry prompt explicitly excludes ads and personal topics", () => {
  assert.match(SYSTEM_PROMPT, /贊助與廣告/);
  assert.match(SYSTEM_PROMPT, /生活與健康/);
  assert.match(SYSTEM_PROMPT, /不得把推測改寫成事實/);
  assert.match(SYSTEM_PROMPT, /不得自行增加英文翻譯/);
  assert.match(SYSTEM_PROMPT, /仍上漲但漲幅收斂/);

  const prompt = buildChunkPrompt({
    episode: { number: 678, title: "測試" },
    chunk: "逐字稿內容",
    index: 0,
    total: 2,
  });
  assert.match(prompt, /NO_INDUSTRY_CONTENT/);
  assert.match(prompt, /不得摘要贊助/);
  assert.match(prompt, /不得擅自附加英文名稱/);
});

test("final prompt keeps uncertainty and uses industry-only sections", () => {
  const prompt = buildFinalPrompt({
    episode: { number: 678, title: "測試" },
    sourceUrl: "https://example.com/EP678.md",
    dateLine: "日期：2026-07-11",
    combined: "候選資料",
  });
  assert.match(prompt, /單價可能下降、總支出未必下降/);
  assert.match(prompt, /仍在漲價但漲幅收斂/);
  assert.match(prompt, /## 核心產業重點/);
  assert.match(prompt, /## 不確定性與觀察條件/);
  assert.doesNotMatch(prompt, /## 主持人提醒/);
});

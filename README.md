# 股癌 Podcast Summarizer

自動從 [whatmkreallysaid.com](https://whatmkreallysaid.com/) 找出最新一集股癌 Podcast 逐字稿，再透過本機 Ollama 的 `gemma4:e4b` 產生只保留產業資訊的繁體中文精簡摘要。

## 環境需求

- Node.js 18 以上
- Windows PowerShell（Windows 上下載公開逐字稿時使用；其他平台使用 Node.js `fetch`）
- 已啟動 Ollama（預設 API：`http://127.0.0.1:11434`）
- Ollama 已有 `gemma4:e4b` 模型

可先確認 Ollama：

```powershell
Invoke-RestMethod http://127.0.0.1:11434/api/tags
```

## 使用方式

摘要最新一集並存到 `summaries/EP<集數>.md`：

```powershell
node .\podcast-summarizer.mjs
```

摘要指定集數：

```powershell
node .\podcast-summarizer.mjs --episode 678
```

只輸出到終端、不寫檔：

```powershell
node .\podcast-summarizer.mjs --no-save
```

指定模型或輸出路徑：

```powershell
node .\podcast-summarizer.mjs --model gemma4:e4b --output .\my-summary.md
```

完整參數：

```powershell
node .\podcast-summarizer.mjs --help
```

## 摘要流程

1. 讀取網站的 `episodes.json`。
2. 以最大集數判定最新一集，不依賴清單排序。
3. 下載該集 Markdown 逐字稿。
4. 將長逐字稿分段交給本機 Ollama 摘要。
5. 排除贊助、生活、健康、家庭、宗教與非產業 Q&A。
6. 再由同一模型保留不確定語氣、去重並整合成產業 Markdown 重點。

執行測試：

```powershell
node --test
```

也可以使用 `npm.cmd start` 與 `npm.cmd test`。若 PowerShell 的執行原則封鎖 `npm.ps1`，請使用上述 `node` 指令或 `npm.cmd`。

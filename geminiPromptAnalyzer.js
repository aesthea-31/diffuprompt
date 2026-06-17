/**
 * geminiPromptAnalyzer.js
 * ─────────────────────────────────────────────────────────────
 * Gemini API 連携モジュール（共通 + Workspace 専用）
 *
 * ■ 移管関数（app.js から移動）
 *   - fetchGeminiModelList(apiKey)
 *   - chooseBestGeminiModel(apiKey)
 *   - fetchGeminiSemanticAnalysis(localResult, steps)
 *
 * ■ 新規実装（Prompt Intelligence Analyzer 用）
 *   - analyzeWorkspacePrompt()
 *   - fetchGeminiPromptAnalysis(data)
 *   - renderWorkspaceGeminiResult(result)
 *
 * 依存:
 *   - app.js  : window.state, showToast, LS_GEMINI_API_KEY
 *   - promptStructureAnalyzer.js : window.buildPromptStructureJSON
 * ─────────────────────────────────────────────────────────────
 */

// ============================================================
// CONFIG & SHARED STATE
// ============================================================

/** localStorage キー（app.js の LS_GEMINI_API_KEY と同値） */
const _GEMINI_LS_KEY = "diffu_gemini_api_key";

/** モデル優先順位（Semantic Dominance 解析も参照） */
const GEMINI_MODEL_PRIORITY = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite"
];

// ============================================================
// ─── 移管関数 ─────────────────────────────────────────────
// ============================================================

/**
 * 利用可能な Gemini モデルのリストを v1beta API から取得する。
 * @param {string} apiKey
 * @returns {Promise<string[]>} e.g. ["models/gemini-2.5-flash", ...]
 */
async function fetchGeminiModelList(apiKey) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey.trim())}`;
  const response = await fetch(url);
  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error?.message || `Model list fetch failed: HTTP ${response.status}`);
  }
  const data = await response.json();
  console.log("[GeminiAnalyzer] Model list:", data);
  return (data.models || []).map(m => m.name);
}

/**
 * GEMINI_MODEL_PRIORITY に従い最適なモデル ID を選択して返す。
 * @param {string} apiKey
 * @returns {Promise<string>}
 */
async function chooseBestGeminiModel(apiKey) {
  let available;
  try {
    available = await fetchGeminiModelList(apiKey);
  } catch (e) {
    console.warn("[GeminiAnalyzer] Could not fetch model list, falling back to gemini-2.5-flash-lite:", e.message);
    return "gemini-2.5-flash-lite";
  }

  for (const candidate of GEMINI_MODEL_PRIORITY) {
    const found = available.some(name => name === `models/${candidate}` || name === candidate);
    if (found) {
      console.log(`[GeminiAnalyzer] Selected model: ${candidate}`);
      return candidate;
    }
  }

  console.warn("[GeminiAnalyzer] No priority model available. Falling back to gemini-2.5-flash-lite.");
  return "gemini-2.5-flash-lite";
}

/**
 * validateGeminiApiKeyFormat — API キーが空でないか検証する。
 * @param {string} key
 * @returns {boolean}
 */
function validateGeminiApiKeyFormat(key) {
  return typeof key === "string" && key.trim().length > 0;
}

/**
 * fetchGeminiSemanticAnalysis
 * Semantic Dominance Analysis パネル向け Gemini 呼び出し。
 * ─ app.js から移管。既存の initAnalysisPanel / Re-Analyze ボタンとの連携を維持。
 *
 * @param {Object} localResult - runSemanticAnalysis() の戻り値
 * @param {number} steps       - Target Sampling Steps
 * @returns {Promise<Object>}  - Gemini が返した分析 JSON
 */
async function fetchGeminiSemanticAnalysis(localResult, steps) {
  const apiKey = localStorage.getItem(_GEMINI_LS_KEY) || "";
  if (!apiKey) {
    throw new Error("Gemini API Key is not set.");
  }
  if (!apiKey.trim()) {
    throw new Error("APIキーを入力してください");
  }

  const posText = localResult.posTokens.map(t => `${t.text} (${t.weight})`).join(", ");
  const negText = localResult.negTokens.map(t => `${t.text} (${t.weight})`).join(", ");

  const systemPrompt = `You are an expert AI analyzing Stable Diffusion prompt structures.
Analyze the following positive and negative prompts.
Respond ONLY in valid JSON format matching exactly this structure:
{
  "classified": {
    "constraint": [{"text": "token text", "weight": 1.2}],
    "restraint": [{"text": "token text", "weight": 0.8}],
    "condition": [{"text": "token text", "weight": 1.0}]
  },
  "wtConstraint": 1.5,
  "wtRestraint": 0.5,
  "wtCondition": 1.0,
  "wtNeg": 2.5,
  "pctDiffusion": 60,
  "pctStructure": 40,
  "causalExplanation": "Explain the causal relationship between positive and negative prompts and Target Sampling Steps: ${steps}, and detect risks of prompt collapse...",
  "assessments": {
    "style": { "detected": true, "matchedKws": ["keyword"], "matchedReinf": ["keyword"], "matchedDanger": [], "stabilityScore": 85, "status": "stable" },
    "grisaille": { "detected": false, "matchedKws": [], "matchedReinf": [], "matchedDanger": [], "stabilityScore": 0, "status": "inactive" },
    "wetonwet": { "detected": false, "matchedKws": [], "matchedReinf": [], "matchedDanger": [], "stabilityScore": 0, "status": "inactive" },
    "costume": { "detected": false, "matchedKws": [], "matchedReinf": [], "matchedDanger": [], "stabilityScore": 0, "status": "inactive" },
    "background": { "detected": false, "matchedKws": [], "matchedReinf": [], "matchedDanger": [], "stabilityScore": 0, "status": "inactive" }
  }
}
Definitions:
- Constraint: structural/boundary terms (e.g. sharp focus, detailed, anatomy)
- Restraint: attenuation/suppression terms (e.g. soft, muted, blurry, smooth)
- Condition: interaction/lighting/field terms (e.g. lighting, bloom, cinematic)
- wtNeg is calculated as sum(2.0 - weight) for negative tokens.
- pctDiffusion + pctStructure must equal 100.
- assessments keys must be exactly: style, grisaille, wetonwet, costume, background.
  - status must be one of: 'stable', 'warning', 'critical', 'inactive'.
  - stabilityScore from 0 to 100.
Positive Prompt: [ ${posText} ]
Negative Prompt: [ ${negText} ]
Target Sampling Steps: ${steps}`;

  const modelId = await chooseBestGeminiModel(apiKey);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  console.log(`[GeminiAnalyzer] fetchGeminiSemanticAnalysis → model: ${modelId}`);

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: systemPrompt }] }],
      generationConfig: { response_mime_type: "application/json" }
    })
  });

  const rawText = await response.text();
  let data;
  try {
    data = JSON.parse(rawText);
  } catch (_) {
    data = rawText;
  }
  console.log(`[GeminiAnalyzer] SemanticAnalysis full response (model: ${modelId}):`, data);

  if (!response.ok) {
    let errMsg = (typeof data === "object" && data?.error?.message)
      ? data.error.message : `HTTP ${response.status}`;
    if (response.status === 401 || errMsg.includes("invalid authentication credentials")) {
      errMsg = "Gemini APIキーが無効、または正しくありません。正しいAPIキーを設定し直してください。";
    }
    throw new Error(errMsg);
  }

  const jsonText = data.candidates[0].content.parts[0].text;
  const result = JSON.parse(jsonText);
  result._usedModel = modelId;
  return result;
}

// ============================================================
// ─── 新規実装: Prompt Intelligence Analyzer ───────────────
// ============================================================

/**
 * fetchGeminiPromptAnalysis
 * gemini-2.5-flash-lite を固定モデルとして使用し、
 * プロンプト構造の7項目を JSON で返す Gemini 呼び出し。
 *
 * @param {Object} data - buildPromptStructureJSON() の戻り値
 * @returns {Promise<Object>}
 */
async function fetchGeminiPromptAnalysis(data) {
  const apiKey = localStorage.getItem(_GEMINI_LS_KEY) || "";
  if (!apiKey.trim()) {
    throw new Error("Gemini API Key is not set. Please save your key in the Analysis tab.");
  }

  // Compact prompt structure for token efficiency
  const compactPhases = (data.phases || []).map(p => ({
    name: p.name,
    order: p.order,
    isNeg: p.isNegative,
    role: p.phaseRole,
    tokens: (p.tokens || []).map(t => ({
      text: t.text,
      w: t.weight,
      pos: t.position,
      role: t.role,
      ...(t.redundancyFlag ? { dup: t.redundancyFlag.type } : {}),
      ...(t.conflictFlag   ? { conflict: true }             : {})
    }))
  }));

  const systemPrompt = `You are an expert Stable Diffusion prompt engineer. Analyze this structured prompt JSON and return your findings as valid JSON only — no explanation text outside the JSON.

PROMPT STRUCTURE:
${JSON.stringify(compactPhases, null, 2)}

METADATA:
- Total tokens: ${data.meta?.totalTokens ?? "unknown"}
- Positive phases: ${data.meta?.positivePhases ?? "?"}
- Negative phases: ${data.meta?.negativePhases ?? "?"}
- Avg weight: ${data.meta?.avgWeight ?? "?"}
- Pre-detected redundant tokens: ${data.meta?.redundantCount ?? 0}
- Pre-detected conflicts: ${data.meta?.conflictCount ?? 0}

Return ONLY valid JSON matching this exact structure:
{
  "strongestTokens": [
    { "text": "token text", "weight": 1.3, "reason": "Why this token is impactful" }
  ],
  "weakestTokens": [
    { "text": "token text", "weight": 0.9, "reason": "Why this token has low influence" }
  ],
  "semanticConflicts": [
    { "tokenA": "token text", "tokenB": "token text", "description": "Nature of the conflict" }
  ],
  "redundantTokens": [
    { "text": "token text", "duplicateOf": "original token text", "suggestion": "Remove or merge" }
  ],
  "duplicateConcepts": [
    { "concept": "concept name", "instances": ["token A", "token B"], "suggestion": "Unify into one token" }
  ],
  "incorrectTokenOrdering": [
    { "token": "token text", "currentPhase": "phase name", "suggestedPhase": "better phase name", "reason": "Reason for reordering" }
  ],
  "phaseHierarchyProblems": [
    { "phase": "phase name", "issue": "Description of the issue", "suggestion": "How to fix it" }
  ]
}

Rules:
- Return 3–6 items per array where applicable. Return empty array [] if none found.
- All string values must be concise (max 120 chars).
- Do NOT include any text outside the JSON object.`;

  // 固定モデル: gemini-2.5-flash-lite
  const modelId = "gemini-2.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  console.log("[GeminiAnalyzer] fetchGeminiPromptAnalysis → model:", modelId);

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: systemPrompt }] }],
      generationConfig: {
        response_mime_type: "application/json",
        temperature: 0.2,
        maxOutputTokens: 2048
      }
    })
  });

  const rawText = await response.text();
  let apiData;
  try {
    apiData = JSON.parse(rawText);
  } catch (_) {
    apiData = rawText;
  }
  console.log("[GeminiAnalyzer] PromptAnalysis full response:", apiData);

  if (!response.ok) {
    let errMsg = (typeof apiData === "object" && apiData?.error?.message)
      ? apiData.error.message : `HTTP ${response.status}`;
    if (response.status === 401 || errMsg.includes("invalid authentication credentials")) {
      errMsg = "Gemini APIキーが無効、または正しくありません。正しいAPIキーを設定し直してください。";
    }
    throw new Error(errMsg);
  }

  const jsonText = apiData.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!jsonText) throw new Error("Gemini returned an empty response.");

  let result;
  try {
    result = JSON.parse(jsonText);
  } catch (e) {
    // Try to extract JSON from a markdown code block if Gemini wrapped it
    const match = jsonText.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (match) {
      result = JSON.parse(match[1]);
    } else {
      throw new Error("Could not parse Gemini JSON response: " + e.message);
    }
  }

  result._usedModel = modelId;
  return result;
}

// ============================================================
// RENDER: Workspace Gemini Result → UI
// ============================================================

/**
 * renderWorkspaceGeminiResult
 * fetchGeminiPromptAnalysis() の結果をワークスペースの
 * Prompt Intelligence Analyzer パネルに描画する。
 *
 * @param {Object} result - fetchGeminiPromptAnalysis() の戻り値
 */
function renderWorkspaceGeminiResult(result) {
  // ── helpers ──────────────────────────────────────────────
  function el(id) { return document.getElementById(id); }

  function renderTokenList(items, textKey = "text", reasonKey = "reason") {
    if (!items || items.length === 0) {
      return '<span class="text-slate-600 italic">None detected.</span>';
    }
    return items.map(item => {
      const text   = item[textKey] || item.text || "—";
      const reason = item[reasonKey] || item.description || item.suggestion || "";
      const weight = item.weight != null ? ` <span class="opacity-60">(${item.weight}x)</span>` : "";
      return `<div class="mb-1.5">
        <span class="text-slate-200 font-semibold">${_escHtml(text)}${weight}</span>
        ${reason ? `<br><span class="text-slate-500 text-[10px] leading-tight">${_escHtml(reason)}</span>` : ""}
      </div>`;
    }).join("");
  }

  function renderPairList(items, keyA, keyB, descKey = "description") {
    if (!items || items.length === 0) {
      return '<span class="text-slate-600 italic">No conflicts detected.</span>';
    }
    return items.map(item => {
      const a    = item[keyA] || "—";
      const b    = item[keyB] || "";
      const desc = item[descKey] || item.suggestion || "";
      return `<div class="mb-1.5">
        <span class="text-rose-400 font-semibold">${_escHtml(a)}</span>
        ${b ? ` <span class="text-slate-500">↔</span> <span class="text-amber-400 font-semibold">${_escHtml(b)}</span>` : ""}
        ${desc ? `<br><span class="text-slate-500 text-[10px] leading-tight">${_escHtml(desc)}</span>` : ""}
      </div>`;
    }).join("");
  }

  function renderPhaseList(items) {
    if (!items || items.length === 0) {
      return '<span class="text-slate-600 italic">No issues detected.</span>';
    }
    return items.map(item => {
      const phase = item.phase || item.token || "—";
      const issue = item.issue || item.reason || "";
      const suggestion = item.suggestion || "";
      return `<div class="mb-1.5">
        <span class="text-purple-400 font-semibold">${_escHtml(phase)}</span>
        ${issue ? `<br><span class="text-slate-400 text-[10px] leading-tight">${_escHtml(issue)}</span>` : ""}
        ${suggestion ? `<br><span class="text-cyan-500 text-[10px] leading-tight">→ ${_escHtml(suggestion)}</span>` : ""}
      </div>`;
    }).join("");
  }

  // ── Strongest Tokens ─────────────────────────────────────
  const strongest = el("pia-strongest-tokens");
  if (strongest) {
    strongest.innerHTML = renderTokenList(result.strongestTokens, "text", "reason");
  }

  // ── Weakest Tokens ───────────────────────────────────────
  const weakest = el("pia-weakest-tokens");
  if (weakest) {
    weakest.innerHTML = renderTokenList(result.weakestTokens, "text", "reason");
  }

  // ── Semantic Conflicts ───────────────────────────────────
  const conflicts = el("pia-semantic-conflicts");
  if (conflicts) {
    conflicts.innerHTML = renderPairList(result.semanticConflicts, "tokenA", "tokenB", "description");
  }

  // ── Redundant Tokens + Duplicate Concepts ────────────────
  const redundant = el("pia-redundant-tokens");
  if (redundant) {
    const redHtml  = renderTokenList(result.redundantTokens, "text", "suggestion");
    const dupItems = (result.duplicateConcepts || []).map(d => ({
      text: `[Concept] ${d.concept}`,
      reason: `${(d.instances || []).join(", ")} — ${d.suggestion || ""}`
    }));
    const dupHtml  = renderTokenList(dupItems, "text", "reason");
    redundant.innerHTML = redHtml + (dupItems.length > 0 ? `<hr class="border-slate-800/60 my-2">${dupHtml}` : "");
  }

  // ── Layer Order (Incorrect Ordering + Phase Hierarchy Problems) ──
  const layerOrder = el("pia-layer-order");
  if (layerOrder) {
    const orderHtml = renderPhaseList(
      (result.incorrectTokenOrdering || []).map(i => ({
        phase: i.token,
        issue: `Currently in: ${i.currentPhase}`,
        suggestion: `Move to: ${i.suggestedPhase} — ${i.reason || ""}`
      }))
    );
    const hierarchyHtml = renderPhaseList(result.phaseHierarchyProblems || []);
    layerOrder.innerHTML =
      `<div class="mb-1 text-[9px] uppercase tracking-wider text-slate-600 font-bold">Token Ordering</div>` +
      orderHtml +
      `<div class="mb-1 mt-2 text-[9px] uppercase tracking-wider text-slate-600 font-bold">Phase Hierarchy</div>` +
      hierarchyHtml;
  }

  // ── Optimization (summary card) ──────────────────────────
  const optimization = el("pia-optimization");
  if (optimization) {
    const totalIssues =
      (result.semanticConflicts?.length  || 0) +
      (result.redundantTokens?.length    || 0) +
      (result.duplicateConcepts?.length  || 0) +
      (result.incorrectTokenOrdering?.length || 0) +
      (result.phaseHierarchyProblems?.length || 0);

    const strongCount = result.strongestTokens?.length || 0;
    const weakCount   = result.weakestTokens?.length   || 0;

    let scoreColor = "text-emerald-400";
    let scoreLabel = "Excellent";
    if (totalIssues >= 8)      { scoreColor = "text-rose-400";   scoreLabel = "Needs Work"; }
    else if (totalIssues >= 4) { scoreColor = "text-amber-400";  scoreLabel = "Fair"; }
    else if (totalIssues >= 2) { scoreColor = "text-cyan-400";   scoreLabel = "Good"; }

    optimization.innerHTML = `
      <div class="flex items-center justify-between mb-2">
        <span class="text-xs font-bold ${scoreColor}">${scoreLabel}</span>
        <span class="text-[10px] text-slate-500 font-mono">${totalIssues} issue${totalIssues !== 1 ? "s" : ""} found</span>
      </div>
      <div class="grid grid-cols-2 gap-1.5 text-[10px]">
        <div class="bg-slate-800/40 rounded p-1.5">
          <span class="text-emerald-400 font-bold">${strongCount}</span>
          <span class="text-slate-500 ml-1">strong drivers</span>
        </div>
        <div class="bg-slate-800/40 rounded p-1.5">
          <span class="text-rose-400 font-bold">${weakCount}</span>
          <span class="text-slate-500 ml-1">weak tokens</span>
        </div>
        <div class="bg-slate-800/40 rounded p-1.5">
          <span class="text-amber-400 font-bold">${result.semanticConflicts?.length || 0}</span>
          <span class="text-slate-500 ml-1">conflicts</span>
        </div>
        <div class="bg-slate-800/40 rounded p-1.5">
          <span class="text-cyan-400 font-bold">${(result.redundantTokens?.length || 0) + (result.duplicateConcepts?.length || 0)}</span>
          <span class="text-slate-500 ml-1">redundancies</span>
        </div>
      </div>
      <div class="mt-2 text-[10px] text-slate-500">
        Analyzed by <span class="text-indigo-400 font-semibold">${result._usedModel || "gemini-2.5-flash-lite"}</span>
      </div>
    `;
  }
}

// ============================================================
// ORCHESTRATOR: analyzeWorkspacePrompt
// ============================================================

/**
 * analyzeWorkspacePrompt
 * Workspace の「Run Intelligence Analysis」ボタンに対応するフロー管理関数。
 *
 * Flow:
 *  1. buildPromptStructureJSON() でローカル構造を抽出
 *  2. fetchGeminiPromptAnalysis() で Gemini に送信
 *  3. renderWorkspaceGeminiResult() で UI に描画
 */
async function analyzeWorkspacePrompt() {
  const btn    = document.getElementById("btn-run-intelligence-analysis");
  const panels = [
    "pia-strongest-tokens",
    "pia-weakest-tokens",
    "pia-semantic-conflicts",
    "pia-redundant-tokens",
    "pia-layer-order",
    "pia-optimization"
  ];

  // ── Guard: API key ──────────────────────────────────────
  const apiKey = localStorage.getItem(_GEMINI_LS_KEY) || "";
  if (!apiKey.trim()) {
    _showAnalysisToast(
      "Gemini API Key が未設定です。Analysisタブでキーを保存してください。",
      "warning"
    );
    return;
  }

  // ── Guard: phases ───────────────────────────────────────
  const phasesSource = (typeof state !== "undefined" && Array.isArray(state.phases))
    ? state.phases : (window.state?.phases || []);
  const hasTokens = phasesSource.some(ph => {
    const toks = ph.isNegative
      ? (ph.tokens || [])
      : (ph.patterns?.[ph.activePatternIndex ?? 0]?.tokens || []);
    return toks.some(t => t.isActive !== false);
  });

  if (!hasTokens) {
    _showAnalysisToast("ワークスペースにトークンがありません。まずフェーズにトークンを追加してください。", "warning");
    return;
  }

  // ── Loading state ───────────────────────────────────────
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> Analyzing with Gemini…`;
  }
  panels.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.innerHTML = `<div class="flex items-center gap-2 text-slate-500 text-[10px]">
        <i class="fa-solid fa-circle-notch fa-spin text-indigo-400"></i> Fetching…
      </div>`;
    }
  });

  try {
    // Step 1: Local structure extraction
    const structureData = (typeof buildPromptStructureJSON === "function")
      ? buildPromptStructureJSON()
      : { phases: [], meta: {} };

    if (!structureData.phases || structureData.phases.length === 0) {
      throw new Error("No active phases found in the prompt structure.");
    }

    // Step 2: Gemini API call
    const result = await fetchGeminiPromptAnalysis(structureData);

    // Step 3: Render results
    renderWorkspaceGeminiResult(result);

    _showAnalysisToast(
      `Intelligence Analysis 完了 (${result._usedModel || "gemini-2.5-flash-lite"})`,
      "success"
    );

  } catch (err) {
    console.error("[GeminiAnalyzer] analyzeWorkspacePrompt failed:", err);
    panels.forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.innerHTML = `<span class="text-rose-400 text-[10px]">
          <i class="fa-solid fa-triangle-exclamation"></i> Error: ${_escHtml(err.message)}
        </span>`;
      }
    });
    _showAnalysisToast(`Gemini Error: ${err.message}`, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> Run Intelligence Analysis`;
    }
  }
}

// ============================================================
// PRIVATE UTILITIES
// ============================================================

/**
 * HTML エスケープ。XSS 防止のため Gemini 応答テキストに使用。
 * @param {string} str
 * @returns {string}
 */
function _escHtml(str) {
  if (typeof str !== "string") str = String(str ?? "");
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * app.js の showToast があれば使用し、なければ console.log にフォールバック。
 * @param {string} message
 * @param {string} [type] - "success" | "warning" | "error"
 */
function _showAnalysisToast(message, type = "info") {
  if (typeof showToast === "function") {
    showToast(message, type);
  } else {
    console.log(`[GeminiAnalyzer][${type}] ${message}`);
  }
}

// ============================================================
// DOM READY: ボタンイベントを接続
// ============================================================
document.addEventListener("DOMContentLoaded", () => {
  const btn = document.getElementById("btn-run-intelligence-analysis");
  if (btn) {
    btn.addEventListener("click", analyzeWorkspacePrompt);
    console.log("[GeminiAnalyzer] btn-run-intelligence-analysis listener attached.");
  }

  // Workspace API key UI logic
  const wsKeyInput = document.getElementById("input-workspace-gemini-key");
  const wsKeySaveBtn = document.getElementById("btn-save-workspace-gemini-key");
  const wsKeyToggleBtn = document.getElementById("btn-toggle-workspace-gemini-key");
  const wsKeyIcon = document.getElementById("icon-eye-workspace-gemini");

  if (wsKeyInput) {
    const savedKey = localStorage.getItem(_GEMINI_LS_KEY);
    if (savedKey) wsKeyInput.value = savedKey;
  }

  if (wsKeySaveBtn && wsKeyInput) {
    wsKeySaveBtn.addEventListener("click", () => {
      const val = wsKeyInput.value.trim();
      localStorage.setItem(_GEMINI_LS_KEY, val);
      _showAnalysisToast("Gemini API Key saved.", "success");
    });
  }

  if (wsKeyToggleBtn && wsKeyInput && wsKeyIcon) {
    wsKeyToggleBtn.addEventListener("click", () => {
      if (wsKeyInput.type === "password") {
        wsKeyInput.type = "text";
        wsKeyIcon.classList.remove("fa-eye");
        wsKeyIcon.classList.add("fa-eye-slash");
      } else {
        wsKeyInput.type = "password";
        wsKeyIcon.classList.remove("fa-eye-slash");
        wsKeyIcon.classList.add("fa-eye");
      }
    });
  }
});

// ============================================================
// GLOBAL EXPORT
// ============================================================
window.fetchGeminiModelList       = fetchGeminiModelList;
window.chooseBestGeminiModel      = chooseBestGeminiModel;
window.validateGeminiApiKeyFormat = validateGeminiApiKeyFormat;
window.fetchGeminiSemanticAnalysis = fetchGeminiSemanticAnalysis;
window.fetchGeminiPromptAnalysis   = fetchGeminiPromptAnalysis;
window.renderWorkspaceGeminiResult = renderWorkspaceGeminiResult;
window.analyzeWorkspacePrompt      = analyzeWorkspacePrompt;

console.log("[GeminiAnalyzer] Module loaded. All Gemini functions available.");

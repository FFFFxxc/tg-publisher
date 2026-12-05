"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Badge, Card, INPUT } from "@/components/ui";

type Config = {
  enabled: boolean;
  required: boolean;
  activeProfile: 1 | 2;
  fallbackEnabled: boolean;
  baseUrl1: string;
  models1: string[];
  baseUrl2: string;
  models2: string[];
  prompt: string;
  timeout: number;
};

type QuickTestResult = {
  mode?: undefined;
  ok: boolean;
  profile: 1 | 2;
  model: string;
  reply: string;
  image_attached: boolean;
  elapsed_ms: number;
  post_id?: number;
  attempts?: { profile: number; model: string; status: string; error_type?: string }[];
};

const VISION_LABELS = {
  confirmed: "Vision подтверждён",
  unconfirmed: "Vision не подтверждён: код не совпал или не указан",
  image_unsupported: "API не принимает изображение для этой модели",
  rate_limited: "Лимит API (429)",
  deferred: "Не отправлено: действует лимит API",
  timeout: "Истекло время ожидания",
  api_error: "Ошибка API",
  network_error: "Ошибка соединения",
  invalid_response: "Неожиданный формат ответа",
  empty_reply: "Пустой ответ",
  refused: "Модель отказалась отвечать",
} as const;

type VisionResult = {
  mode: "vision_suite";
  ok: true;
  profile: 1 | 2;
  image_url: string;
  image_width?: number;
  image_height?: number;
  results: {
    model: string;
    status: keyof typeof VISION_LABELS;
    elapsed_ms?: number;
    http_status?: number;
    retry_after?: number;
    reply?: string;
    meaning?: string | null;
    caption?: string | null;
  }[];
};

type TestResult = QuickTestResult | VisionResult;

function VisionReport({ result }: { result: VisionResult }) {
  const confirmed = result.results.filter((model) => model.status === "confirmed").length;
  return (
    <section className="mt-4 space-y-3" aria-label="Результаты проверки Vision">
      <p role="status" className="text-sm font-semibold text-ink">Vision подтверждён: {confirmed} из {result.results.length}</p>
      <div className="rounded-xl border border-line bg-tint p-3">
        <p className="mb-2 text-xs text-muted">Все модели получают один и тот же мем. Проверочный код нужен только для Vision, а не для оценки подписи.</p>
        {/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(result.image_url) && (
          <Image unoptimized src={result.image_url} alt="Тестовое изображение и проверочный код" width={result.image_width ?? 480} height={result.image_height ?? 300} className="h-auto w-full max-w-sm rounded-lg" />
        )}
      </div>
      <ol className="space-y-2">
        {result.results.map((model, index) => (
          <li key={model.model} className="rounded-xl border border-line bg-tint p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="break-all text-sm font-semibold text-ink">{index + 1}. {model.model}</span>
              {model.elapsed_ms !== undefined && <span className="text-xs tabular-nums text-muted">{(model.elapsed_ms / 1000).toFixed(1)} с</span>}
            </div>
            <p className={`mt-1 text-xs font-semibold ${model.status === "confirmed" ? "text-success" : "text-warning"}`}>
              {VISION_LABELS[model.status]}{model.http_status ? ` · HTTP ${model.http_status}` : ""}{model.retry_after ? ` · пауза API от ${model.retry_after} с` : ""}
            </p>
            {model.meaning && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink"><b>Как поняла мем:</b> {model.meaning}</p>}
            {model.caption && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink"><b>Подпись:</b> {model.caption}</p>}
            {model.reply && (model.caption || model.meaning ? (
              <details className="mt-2 text-xs text-muted">
                <summary className="cursor-pointer">Полный ответ</summary>
                <p className="mt-2 whitespace-pre-wrap break-words">{model.reply}</p>
              </details>
            ) : <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink">{model.reply}</p>)}
          </li>
        ))}
      </ol>
    </section>
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function initialConfig(initial: any): Config {
  return {
    enabled: !!initial?.ai_enabled,
    required: !!initial?.ai_required,
    activeProfile: Number(initial?.ai_active_profile) === 2 ? 2 : 1,
    fallbackEnabled: initial?.ai_fallback_enabled !== false,
    baseUrl1: initial?.ai_base_url ?? "",
    models1: initial?.ai_models?.length ? initial.ai_models : [initial?.ai_model || ""],
    baseUrl2: initial?.ai_secondary_base_url ?? "",
    models2: initial?.ai_secondary_models?.length ? initial.ai_secondary_models : [initial?.ai_secondary_model || ""],
    prompt: initial?.ai_prompt ?? "",
    timeout: Number(initial?.ai_timeout ?? 40),
  };
}

function keyState(initial: any, secondary = false) {
  const key = secondary ? initial?.secondary_api_key : initial?.api_key;
  const configured = secondary ? initial?.secondary_api_key_configured : initial?.api_key_configured;
  return { configured: !!(configured ?? key?.configured), mask: key?.mask ?? "" };
}

async function waitForTest(actionId: string): Promise<TestResult> {
  const deadline = Date.now() + 360_000;
  while (Date.now() < deadline) {
    await sleep(1500);
    const response = await fetch(`/api/dash/actions/${actionId}`);
    if (!response.ok) continue;
    const action = await response.json();
    if (action.status === "completed") return action.result as TestResult;
    if (action.status === "failed") throw new Error(action.error || "Проверка завершилась с ошибкой");
  }
  throw new Error("Проверка заняла больше 6 минут. Проверьте журнал работы.");
}

export default function AiForm({ initial }: { initial: any }) {
  const [config, setConfig] = useState<Config>(() => initialConfig(initial));
  const [baseline, setBaseline] = useState<Config>(() => initialConfig(initial));
  const [keys, setKeys] = useState(() => ({ 1: keyState(initial), 2: keyState(initial, true) }));
  const [newKeys, setNewKeys] = useState({ 1: "", 2: "" });
  const [clearKeys, setClearKeys] = useState({ 1: false, 2: false });
  const [testText, setTestText] = useState("Сделай короткую и живую подпись к этому посту.");
  const [testPostId, setTestPostId] = useState("");
  const [testing, setTesting] = useState<1 | 2 | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<1 | 2, TestResult>>>({});
  const [testErrors, setTestErrors] = useState<Partial<Record<1 | 2, string>>>({});
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  const dirty = useMemo(
    () => JSON.stringify(config) !== JSON.stringify(baseline) || !!newKeys[1].trim() || !!newKeys[2].trim() || clearKeys[1] || clearKeys[2],
    [baseline, clearKeys, config, newKeys],
  );

  function update<K extends keyof Config>(key: K, value: Config[K]) {
    setConfig((current) => ({ ...current, [key]: value }));
    setMsg("");
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setMsg("");
    setErr("");
    if (config.baseUrl1 !== baseline.baseUrl1 && keys[1].configured && !newKeys[1].trim() && !clearKeys[1]) {
      setErr("Для нового адреса профиля 1 введите его API-ключ.");
      return;
    }
    if (config.baseUrl2 !== baseline.baseUrl2 && keys[2].configured && !newKeys[2].trim() && !clearKeys[2]) {
      setErr("Для нового адреса профиля 2 введите его API-ключ.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/dash/ai", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ai_enabled: config.enabled,
          ai_required: config.required,
          ai_active_profile: config.activeProfile,
          ai_fallback_enabled: config.fallbackEnabled,
          ai_base_url: config.baseUrl1,
          ai_models: config.models1.map((model) => model.trim()).filter(Boolean),
          ai_secondary_base_url: config.baseUrl2,
          ai_secondary_models: config.models2.map((model) => model.trim()).filter(Boolean),
          ai_prompt: config.prompt,
          ai_timeout: Number(config.timeout),
          ...(newKeys[1].trim() ? { api_key: newKeys[1] } : {}),
          ...(clearKeys[1] ? { clear_api_key: true } : {}),
          ...(newKeys[2].trim() ? { secondary_api_key: newKeys[2] } : {}),
          ...(clearKeys[2] ? { clear_secondary_api_key: true } : {}),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || `Ошибка ${response.status}`);
      const saved = data?.settings ?? data;
      const nextConfig = saved?.ai_base_url !== undefined ? initialConfig(saved) : config;
      setBaseline(nextConfig);
      setConfig(nextConfig);
      setKeys({
        1: saved?.api_key || saved?.api_key_configured !== undefined ? keyState(saved) : { configured: clearKeys[1] ? false : keys[1].configured || !!newKeys[1].trim(), mask: saved?.api_key?.mask ?? (clearKeys[1] ? "" : keys[1].mask) },
        2: saved?.secondary_api_key || saved?.secondary_api_key_configured !== undefined ? keyState(saved, true) : { configured: clearKeys[2] ? false : keys[2].configured || !!newKeys[2].trim(), mask: saved?.secondary_api_key?.mask ?? (clearKeys[2] ? "" : keys[2].mask) },
      });
      setNewKeys({ 1: "", 2: "" });
      setClearKeys({ 1: false, 2: false });
      setMsg("Настройки сохранены. Тесты теперь используют эти значения.");
      router.refresh();
    } catch (error: any) {
      setErr(error?.message ?? "Не удалось сохранить настройки");
    } finally {
      setBusy(false);
    }
  }

  async function runTest(profile: 1 | 2, vision = true) {
    if (dirty || testing) return;
    setTesting(profile);
    setTestErrors((current) => ({ ...current, [profile]: "" }));
    setTestResults((current) => ({ ...current, [profile]: undefined }));
    try {
      const postId = Number(testPostId);
      const response = await fetch("/api/dash/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vision
          ? { profile, vision_suite: true }
          : { profile, text: testText, ...(Number.isInteger(postId) && postId > 0 ? { post_id: postId } : {}) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || `Ошибка ${response.status}`);
      if (!data?.action_id) throw new Error("Сервер не вернул номер проверки");
      const result = await waitForTest(data.action_id);
      if (!result?.ok) throw new Error("Сервис не подтвердил успешный ответ");
      if (vision && result.mode !== "vision_suite") throw new Error("Сервис не вернул результаты проверки Vision");
      setTestResults((current) => ({ ...current, [profile]: result }));
    } catch (error: any) {
      setTestErrors((current) => ({ ...current, [profile]: error?.message ?? "Проверка не удалась" }));
    } finally {
      setTesting(null);
    }
  }

  function profileCard(profile: 1 | 2) {
    const baseKey = profile === 1 ? "baseUrl1" : "baseUrl2";
    const modelKey = profile === 1 ? "models1" : "models2";
    const models = config[modelKey];
    const result = testResults[profile];
    const testError = testErrors[profile];
    return (
      <Card key={profile} title={`Профиль ${profile}`} description="Один API-сервис и до трёх моделей. Модели проверяются сверху вниз." className={config.activeProfile === profile ? "ring-1 ring-accent" : ""}>
        <div className="space-y-4">
          <label className="field-label">Адрес API<input type="url" value={config[baseKey]} onChange={(e) => update(baseKey, e.target.value)} placeholder="https://api.openai.com/v1" className={INPUT} /><span className="field-help">При смене адреса необходимо снова ввести ключ этого профиля.</span></label>
          <fieldset className="space-y-2"><legend className="mb-2 text-xs font-semibold text-muted">Модели по порядку проверки</legend>
            {models.map((model, index) => <div key={index} className="flex items-center gap-2">
              <label className="field-label min-w-0 flex-1">{index === 0 ? "Основная модель" : `Запасная модель ${index}`}<input value={model} maxLength={200} onChange={(e) => update(modelKey, models.map((value, i) => i === index ? e.target.value : value))} placeholder="Точное название модели у сервиса" className={INPUT} /></label>
              <button type="button" aria-label={`Поднять модель ${index + 1} профиля ${profile}`} disabled={index === 0} onClick={() => { const next = [...models]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; update(modelKey, next); }} className="button-secondary mt-5 disabled:opacity-30">↑</button>
              <button type="button" aria-label={`Удалить модель ${index + 1} профиля ${profile}`} disabled={models.length === 1} onClick={() => update(modelKey, models.filter((_, i) => i !== index))} className="button-secondary mt-5 disabled:opacity-30">×</button>
            </div>)}
            <button type="button" disabled={models.length >= 3} onClick={() => update(modelKey, [...models, ""])} className="button-secondary disabled:opacity-30">Добавить запасную модель</button>
            <p className="field-help">До 3 моделей на один API-ключ. При ошибке, пустом ответе или отказе бот пробует следующую модель.</p>
          </fieldset>
          <label className="field-label">API-ключ<input type="password" autoComplete="new-password" value={newKeys[profile]} disabled={clearKeys[profile]} onChange={(e) => setNewKeys((current) => ({ ...current, [profile]: e.target.value }))} placeholder={keys[profile].configured ? "Оставьте пустым, чтобы сохранить текущий" : "Вставьте API-ключ"} className={INPUT} /></label>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className={keys[profile].configured ? "text-success" : "text-warning"}>{keys[profile].configured ? <>Ключ сохранён: <span className="font-mono">{keys[profile].mask || "••••"}</span></> : "Ключ не задан"}</span>
            {keys[profile].configured && <label className="flex cursor-pointer items-center gap-2 text-muted"><input type="checkbox" checked={clearKeys[profile]} onChange={(e) => { const checked = e.target.checked; setClearKeys((current) => ({ ...current, [profile]: checked })); if (checked) setNewKeys((current) => ({ ...current, [profile]: "" })); }} />Удалить сохранённый ключ</label>}
          </div>
          <div className="border-t border-line pt-4">
            <button type="button" onClick={() => runTest(profile)} disabled={dirty || testing !== null || !keys[profile].configured} className="button-secondary disabled:cursor-not-allowed disabled:opacity-50">{testing === profile ? "Проверка выполняется…" : `Проверить Vision · профиль ${profile}`}</button>
            <p className="mt-2 text-xs text-muted">Проверяет все модели сверху вниз, по одному запросу с паузой 3 секунды. При лимите API пауза дольше.</p>
            {dirty && <p className="mt-2 text-xs text-warning">Сначала сохраните изменения — тест всегда использует сохранённые настройки.</p>}
            {!dirty && !keys[profile].configured && <p className="mt-2 text-xs text-warning">Сначала добавьте и сохраните ключ.</p>}
            {testError && <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-tint p-3 text-xs text-danger">{testError}</div>}
            {result?.mode === "vision_suite" && <VisionReport result={result} />}
            {result && result.mode !== "vision_suite" && <div role="status" className="mt-3 rounded-lg border border-success-line bg-success-tint p-3 text-xs text-success"><div className="flex flex-wrap gap-2"><Badge v="completed">Быстрая проба</Badge><span>{result.model}</span><span>{result.elapsed_ms} мс</span>{result.image_attached && <span>· изображение приложено</span>}</div><div className="mt-3 whitespace-pre-wrap leading-5 text-ink">{result.reply}</div></div>}
          </div>
        </div>
      </Card>
    );
  }

  return (
    <form onSubmit={save} className="space-y-5">
      <Card title="Общие настройки" description="Они действуют для обоих профилей.">
        <div className="grid gap-4 md:grid-cols-2">
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-tint p-4 text-sm text-ink"><input className="mt-0.5 accent-accent" type="checkbox" checked={config.enabled} onChange={(e) => update("enabled", e.target.checked)} /><span><b className="block">Использовать нейросеть</b><span className="mt-1 block text-xs leading-5 text-muted">Бот улучшает подпись перед публикацией.</span></span></label>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-tint p-4 text-sm text-ink"><input className="mt-0.5 accent-accent" type="checkbox" checked={config.required} onChange={(e) => update("required", e.target.checked)} /><span><b className="block">Не публиковать при ошибке AI</b><span className="mt-1 block text-xs leading-5 text-muted">Защищает канал от публикации исходного текста, если AI не ответил.</span></span></label>
          <fieldset className="rounded-xl border border-line bg-tint p-4 md:col-span-2"><legend className="px-1 text-xs font-semibold text-muted">С какого профиля начинать</legend><div className="mt-1 flex flex-wrap gap-3">{([1, 2] as const).map((profile) => <label key={profile} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-4 py-3 text-sm ${config.activeProfile === profile ? "border-line-strong bg-selected text-accent" : "border-line text-muted"}`}><input type="radio" name="active-profile" checked={config.activeProfile === profile} onChange={() => update("activeProfile", profile)} />Профиль {profile}</label>)}</div><p className="mt-2 text-xs text-muted">Для каждой публикации бот начинает с первой модели выбранного профиля. Если включены запасные варианты, бот пробует остальные модели по порядку, затем другой настроенный профиль. Первый удачный ответ останавливает цепочку.</p></fieldset>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-tint p-4 md:col-span-2 text-sm text-ink"><input type="checkbox" className="mt-1 accent-accent" checked={config.fallbackEnabled} onChange={(e) => update("fallbackEnabled", e.target.checked)} /><span><b className="block">Автоматически пробовать запасные модели и второй профиль</b><span className="field-help">При ошибке подключения, лимите, пустом ответе или отказе. Отключённая опция оставляет только первую модель выбранного профиля. Используются лишь указанные вами модели; тарифы определяет AI-сервис.</span></span></label>
          <label className="field-label">Лимит времени одной попытки, секунд<input type="number" min={5} max={300} value={config.timeout} onChange={(e) => update("timeout", Number(e.target.value))} className={INPUT} /><span className="field-help">От 5 до 300 секунд. Вся цепочка ограничена 5 минутами: при большом лимите время делится между моделями. Ошибка всех вариантов обрабатывается настройкой «Не публиковать при ошибке AI».</span></label>
          <label className="field-label md:col-span-2">Инструкция для нейросети<textarea rows={6} value={config.prompt} onChange={(e) => update("prompt", e.target.value)} className={INPUT} /><span className="field-help">Опишите стиль, длину и правила для новых подписей.</span></label>
        </div>
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">{profileCard(1)}{profileCard(2)}</div>

      <details className="rounded-xl border border-line bg-tint p-4">
        <summary className="cursor-pointer text-sm font-semibold text-ink">Быстрая проба с другим текстом или постом</summary>
        <p className="my-3 text-xs text-muted">Останавливается на первом удачном ответе внутри профиля. Полную проверку Vision запускайте кнопкой в карточке профиля.</p>
        <div className="grid gap-4 md:grid-cols-[1fr_220px]">
          <label className="field-label">Пробный текст<input value={testText} onChange={(e) => setTestText(e.target.value)} className={INPUT} /></label>
          <label className="field-label">Номер поста с изображением <span className="field-help">Необязательно</span><input type="number" min={1} step={1} value={testPostId} onChange={(e) => setTestPostId(e.target.value)} placeholder="Например: 42" className={INPUT} /></label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {([1, 2] as const).map((profile) => <button key={profile} type="button" onClick={() => runTest(profile, false)} disabled={dirty || testing !== null || !keys[profile].configured} className="button-secondary disabled:opacity-50">Проба профиля {profile}</button>)}
        </div>
      </details>

      <div className="surface sticky bottom-3 z-20 flex flex-wrap items-center gap-3 p-4">
        <button disabled={busy || !dirty} className="button-primary disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Сохраняем…" : dirty ? "Сохранить настройки" : "Изменения сохранены"}</button>
        {dirty && <span className="text-xs text-warning">Есть несохранённые изменения.</span>}
        {msg && <span role="status" className="text-xs text-success">{msg}</span>}
        {err && <span role="alert" className="text-xs text-danger">{err}</span>}
      </div>
    </form>
  );
}

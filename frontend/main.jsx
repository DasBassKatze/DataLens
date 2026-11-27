import React, { useState, useEffect, useCallback, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUpFromLine,
  ArrowDownToLine,
  ArrowRight,
  Database,
  Table2,
  History,
  ShieldCheck,
  Wifi,
  WifiOff,
  Plug,
  MessageSquare,
  SlidersHorizontal,
  Plus,
  Search,
  ArrowDownUp,
  Copy,
  Scissors,
  PenLine,
  X,
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  LogOut,
  Info,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import "./style.css";
const icons = {
  sort: ArrowDownUp,
  filter: SlidersHorizontal,
  update: PenLine,
  append: Plus,
  add_column: Plus,
  deduplicate: Copy,
  normalize: Scissors,
  verify: Search,
};
const labels = {
  sort: "Сортировать",
  filter: "Отфильтровать",
  update: "Изменить значения",
  append: "Добавить строку",
  add_column: "Добавить столбец",
  deduplicate: "Убрать дубли",
  normalize: "Очистить пробелы",
  verify: "Проверить в интернете",
};
function Modal({ title, children, actions, onClose, busy }) {
  const ref = useRef();
  useEffect(() => {
    ref.current?.showModal();
    return () => ref.current?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button disabled={busy} onClick={onClose} aria-label="Закрыть">
          <X size={18} />
        </button>
      </div>
      <div className="modal-body">{children}</div>
      <div className="modal-actions">{actions}</div>
    </dialog>
  );
}
function App() {
  const [me, setMe] = useState(null),
    [initial, setInitial] = useState(true),
    [datasets, setDatasets] = useState([]),
    [datasetId, setDatasetId] = useState(""),
    [data, setData] = useState(null),
    [versions, setVersions] = useState([]),
    [version, setVersion] = useState(""),
    [page, setPage] = useState(0),
    [nav, setNav] = useState("work"),
    [events, setEvents] = useState([]);
  const [connection, setConnection] = useState({
      server: false,
      agent: { connected: false },
      checked: null,
    }),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [modal, setModal] = useState(null),
    [upload, setUpload] = useState(null),
    [sheet, setSheet] = useState("");
  const [action, setAction] = useState("sort"),
    [column, setColumn] = useState(""),
    [keyColumn, setKeyColumn] = useState(""),
    [match, setMatch] = useState(""),
    [value, setValue] = useState(""),
    [direction, setDirection] = useState("asc"),
    [numeric, setNumeric] = useState(false),
    [filterMode, setFilterMode] = useState("contains"),
    [newName, setNewName] = useState(""),
    [newValues, setNewValues] = useState({}),
    [rowNumber, setRowNumber] = useState(1),
    [characteristic, setCharacteristic] = useState("диаметр"),
    [brandColumn, setBrandColumn] = useState("");
  const [mode, setMode] = useState("actions"),
    [prompt, setPrompt] = useState(""),
    [messages, setMessages] = useState([]),
    [job, setJob] = useState(null),
    [jobState, setJobState] = useState(""),
    [policy, setPolicy] = useState(null),
    [historyBusy, setHistoryBusy] = useState(false);
  const fileRef = useRef(),
    csrf = useRef("");
  const api = useCallback(async (path, options = {}) => {
    const headers = { ...options.headers };
    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.json);
      delete options.json;
    }
    if (options.method && options.method !== "GET")
      headers["X-CSRF-Token"] = csrf.current;
    const response = await fetch("/api" + path, {
      ...options,
      headers,
      credentials: "same-origin",
      signal: options.signal || AbortSignal.timeout(25000),
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw Error("Сервер вернул некорректный ответ");
    }
    if (!response.ok) {
      if (response.status === 401) {
        setMe(null);
        setJob(null);
        csrf.current = "";
      }
      const e = new Error(result.error?.message || "Ошибка запроса");
      e.status = response.status;
      throw e;
    }
    return result;
  }, []);
  const attempt = async (fn) => {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(
        e.name === "TimeoutError"
          ? "Сервер не ответил вовремя. Проверьте связь."
          : e.message,
      );
    } finally {
      setBusy(false);
    }
  };
  const list = useCallback(async () => {
    const r = await api("/datasets");
    setDatasets(r.datasets);
    return r.datasets;
  }, [api]);
  async function initialize() {
    try {
      const r = await api("/me");
      csrf.current = r.csrf;
      setMe(r);
      const d = await list();
      if (d.length) setDatasetId(d[0].id);
    } catch (e) {
      if (e.status !== 401) setError(e.message);
    } finally {
      setInitial(false);
    }
  }
  useEffect(() => {
    initialize();
  }, []);
  useEffect(() => {
    let alive = true,
      controller;
    async function check() {
      controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const res = await fetch("/api/health", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        const health = await res.json();
        if (health.status !== "ok") throw Error();
        let status = { agent: { connected: false } };
        if (me) {
          const r = await fetch("/api/status", {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          });
          if (r.ok) status = await r.json();
        }
        if (alive)
          setConnection({
            server: true,
            agent: status.agent,
            checked: Date.now(),
          });
      } catch {
        if (alive)
          setConnection((c) => ({
            ...c,
            server: false,
            agent: { ...c.agent, connected: false, busy: false },
            checked: Date.now(),
          }));
      } finally {
        clearTimeout(timer);
      }
    }
    check();
    const id = setInterval(check, 10000);
    const offline = () =>
      setConnection((c) => ({
        ...c,
        server: false,
        agent: { ...c.agent, connected: false, busy: false },
        checked: Date.now(),
      }));
    window.addEventListener("online", check);
    window.addEventListener("offline", offline);
    return () => {
      alive = false;
      clearInterval(id);
      controller?.abort();
      window.removeEventListener("online", check);
      window.removeEventListener("offline", offline);
    };
  }, [me]);
  useEffect(() => {
    if (!datasetId) {
      setData(null);
      return;
    }
    let stale = false;
    setError("");
    api(
      `/datasets/${datasetId}${version ? "?version=" + encodeURIComponent(version) + "&page=" + page : "?page=" + page}`,
    )
      .then(async (r) => {
        if (stale) return;
        setData(r);
        setColumn((c) => (r.headers.includes(c) ? c : r.headers[0]));
        setKeyColumn((c) => (r.headers.includes(c) ? c : r.headers[0]));
        const v = await api(`/datasets/${datasetId}/versions`);
        if (!stale) setVersions(v.versions);
      })
      .catch((e) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [datasetId, version, page, api]);
  async function reload(head) {
    setVersion(head || "");
    setPage(0);
    const r = await api(
      `/datasets/${datasetId}${head ? "?version=" + head : ""}`,
    );
    setData(r);
    setVersions((await api(`/datasets/${datasetId}/versions`)).versions);
    await list();
  }
  useEffect(() => {
    if (!job) return;
    let active = true,
      timer;
    async function poll() {
      try {
        const r = await api("/jobs/" + job);
        if (!active) return;
        setJobState(r.status);
        if (["failed", "expired", "cancelled"].includes(r.status)) {
          setJob(null);
          setMessages((m) => [
            ...m,
            {
              role: "assistant",
              text:
                r.status === "expired"
                  ? "Время ожидания истекло. Подключите агент на ПК и повторите запрос."
                  : r.status === "cancelled"
                    ? "Задание отменено."
                    : "Модель недоступна или вернула недопустимый ответ. Проверьте агент.",
            },
          ]);
          return;
        }
        if (r.status === "done") {
          setJob(null);
          const done = await api("/jobs/" + job + "/preview", {
            method: "POST",
            json: {},
          });
          setMessages((m) => [...m, { role: "assistant", text: done.message }]);
          if (done.proposal)
            setModal({ type: "proposal", proposal: done.proposal });
          return;
        }
        timer = setTimeout(poll, 3000);
      } catch (e) {
        if (active) {
          setError(e.message);
          timer = setTimeout(poll, 10000);
        }
      }
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job, api]);
  async function sendFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError("Максимальный размер файла — 5 МБ");
      return;
    }
    await attempt(async () => {
      const r = await api("/uploads", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
        },
        body: file,
      });
      setUpload(r);
      setSheet((r.sheets.find((s) => !s.hidden) || r.sheets[0]).name);
      setModal({ type: "upload" });
    });
    if (fileRef.current) fileRef.current.value = "";
  }
  async function importUpload() {
    await attempt(async () => {
      const r = await api("/datasets", {
        method: "POST",
        json: { upload_id: upload.upload_id, sheet, title: upload.name },
      });
      setVersion("");
      setPage(0);
      await list();
      setDatasetId(r.id);
      setMessages([]);
      setModal(null);
      setNotice("Таблица загружена. Интернет и передача модели выключены.");
    });
  }
  async function sample() {
    const s =
      "Партномер;Наименование;Бренд;Диаметр, мм;Материал\n00123;Диск тормозной передний;Bosch;280;Чугун\n00456;Диск тормозной задний;TRW;300;Чугун\n00789;Диск вентилируемый;Brembo;312;Чугун\n00456;Диск тормозной задний;TRW;300;Чугун";
    await sendFile(new File([s], "example.csv", { type: "text/csv" }));
  }
  function operation() {
    if (action === "sort") return { op: action, column, direction, numeric };
    if (action === "filter")
      return { op: action, column, mode: filterMode, value };
    if (action === "update")
      return {
        op: action,
        column,
        where: { column: keyColumn, equals: match },
        value,
      };
    if (action === "append")
      return {
        op: action,
        rows: [
          Object.fromEntries(data.headers.map((h) => [h, newValues[h] || ""])),
        ],
      };
    if (action === "add_column") return { op: action, column: newName, value };
    return { op: action, column };
  }
  async function preview() {
    if (!data) return;
    await attempt(async () => {
      if (action === "verify") {
        const r = await api(`/datasets/${datasetId}/verify`, {
          method: "POST",
          json: {
            base_version: data.version,
            row: Number(rowNumber) - 1,
            identity_column: keyColumn,
            ...(brandColumn ? { brand_column: brandColumn } : {}),
            target_column: column,
            characteristic,
          },
        });
        setModal(
          r.proposal
            ? { type: "proposal", proposal: r.proposal, evidence: r.evidence }
            : { type: "evidence", evidence: r.evidence },
        );
        return;
      }
      const r = await api(`/datasets/${datasetId}/proposals`, {
        method: "POST",
        json: { base_version: data.version, operations: [operation()] },
      });
      setModal({ type: "proposal", proposal: r });
    });
  }
  async function confirm() {
    await attempt(async () => {
      const p = modal.proposal;
      const result = await api(
        `/datasets/${datasetId}/proposals/${p.id}/commit`,
        { method: "POST", json: { confirmation_token: p.confirmation_token } },
      );
      await reload(result.version);
      setModal(null);
      setNotice("Изменения подтверждены. Создана новая версия таблицы.");
    });
  }
  async function sendChat(e) {
    e.preventDefault();
    if (!prompt.trim() || !data) return;
    const text = prompt;
    await attempt(async () => {
      const r = await api(`/datasets/${datasetId}/chat`, {
        method: "POST",
        json: {
          prompt: text,
          base_version: data.version,
          history: messages
            .slice(-4)
            .map((m) => ({ role: m.role, text: m.text.slice(0, 1000) })),
        },
      });
      setMessages((m) => [...m, { role: "user", text }]);
      setPrompt("");
      setJob(r.job_id);
      setJobState("queued");
    });
  }
  function openPolicy() {
    if (!data) return;
    setPolicy({ ...data.dataset.policy });
    setModal({ type: "policy" });
  }
  async function savePolicy() {
    await attempt(async () => {
      await api(`/datasets/${datasetId}/policy`, {
        method: "POST",
        json: { ...policy, expected_revision: data.dataset.policy_revision },
      });
      await reload(data.version);
      setModal(null);
      setNotice("Разрешения обновлены. Старые задания модели отменены.");
    });
  }
  async function openHistory() {
    setNav("history");
    if (!datasetId) return;
    setHistoryBusy(true);
    try {
      setEvents((await api(`/datasets/${datasetId}/events`)).events);
    } catch (e) {
      setError(e.message);
    } finally {
      setHistoryBusy(false);
    }
  }
  async function login(e) {
    e.preventDefault();
    const values = new FormData(e.currentTarget);
    await attempt(async () => {
      await api("/auth/login", {
        method: "POST",
        json: {
          username: values.get("username"),
          password: values.get("password"),
        },
      });
      await initialize();
    });
  }
  async function logout() {
    await attempt(async () => {
      await api("/auth/logout", { method: "POST", json: {} });
      setMe(null);
      setData(null);
      setDatasets([]);
      setDatasetId("");
      setJob(null);
      csrf.current = "";
    });
  }
  const isHead = data?.version === data?.dataset.head;
  const last = connection.checked
    ? new Date(connection.checked).toLocaleTimeString("ru-RU")
    : "";
  const connectionUI = (
    <div className="connections">
      <span
        className={"connection " + (connection.server ? "online" : "offline")}
        title={"Последняя проверка: " + last}
      >
        {connection.server ? <Wifi size={13} /> : <WifiOff size={13} />} Сервер:{" "}
        {connection.server ? "подключён" : "нет связи"}
      </span>
      <span
        className={
          "connection " +
          (connection.server && connection.agent?.connected
            ? "online"
            : "offline")
        }
        title={
          connection.agent?.last_seen
            ? "Последний ответ агента: " +
              new Date(connection.agent.last_seen).toLocaleString("ru-RU")
            : "Агент ещё не подключался"
        }
      >
        <Plug size={13} /> ПК с ИИ:{" "}
        {!connection.server
          ? "статус неизвестен"
          : connection.agent?.busy
            ? "модель занята"
            : connection.agent?.connected
              ? "подключён"
              : "нет связи"}
      </span>
    </div>
  );
  if (initial)
    return (
      <div className="center">
        <LoaderCircle className="spin" /> Подключение к серверу…
      </div>
    );
  if (!me)
    return (
      <div className="login-page">
        <div className="login-card">
          <div className="brand">
            <Database /> data<span>lens</span>
          </div>
          <h1>
            Ваши таблицы.
            <br />
            Под вашим контролем.
          </h1>
          <p>
            Войдите, чтобы открыть сохранённые каталоги и обрабатывать данные.
          </p>
          {connectionUI}
          <form onSubmit={login}>
            <label>
              Пользователь
              <input
                name="username"
                required
                maxLength={64}
                autoComplete="username"
                defaultValue="admin"
              />
            </label>
            <label>
              Пароль
              <input
                name="password"
                type="password"
                required
                maxLength={256}
                autoComplete="current-password"
              />
            </label>
            <button className="button primary" disabled={busy}>
              Войти <ArrowRight size={15} />
            </button>
          </form>
          <a href="/signin-with-chatgpt?return_to=%2F" target="_top">
            Веб-версия: войти через ChatGPT ↗
          </a>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <small>Ключи и адрес модели никогда не передаются в браузер.</small>
        </div>
      </div>
    );
  return (
    <>
      <aside className="sidebar">
        <a className="brand" href="/">
          <Database /> data<span>lens</span>
          <i>/</i>
        </a>
        <div className="workspace">
          <span className="avatar">{me.user.name[0]}</span>
          <div>
            <strong>{me.user.name}</strong>
            <small>Защищённое пространство</small>
          </div>
          <ShieldCheck size={16} />
        </div>
        <div className="navlabel">РАБОЧЕЕ ПРОСТРАНСТВО</div>
        <button
          className={"nav " + (nav === "work" ? "active" : "")}
          onClick={() => setNav("work")}
        >
          <Table2 size={17} />
          <span>Обработка данных</span>
        </button>
        <button
          className={"nav " + (nav === "history" ? "active" : "")}
          onClick={openHistory}
        >
          <History size={17} />
          <span>История и версии</span>
        </button>
        <button
          className={"nav " + (nav === "rules" ? "active" : "")}
          onClick={() => setNav("rules")}
        >
          <ShieldCheck size={17} />
          <span>Правила и безопасность</span>
        </button>
        <div className="catalogs">
          <div className="navlabel">
            ВАШИ ТАБЛИЦЫ <b>{datasets.length}</b>
          </div>
          {datasets.length ? (
            datasets.map((d) => (
              <button
                key={d.id}
                className={"catalog " + (d.id === datasetId ? "chosen" : "")}
                disabled={busy || !!job}
                onClick={() => {
                  setDatasetId(d.id);
                  setVersion("");
                  setPage(0);
                  setNav("work");
                  setMessages([]);
                }}
                title={d.title}
              >
                <Database size={13} />
                <span>{d.title}</span>
              </button>
            ))
          ) : (
            <p>
              Загруженные таблицы
              <br />
              появятся здесь
            </p>
          )}
        </div>
        <div className="sidebar-bottom">
          <span className="private-label">
            <ShieldCheck size={13} /> Личное хранилище
          </span>
          <p>
            Оригиналы и версии на сервере.
            <br />
            Модель — на вашем ПК.
          </p>
          {me.auth_mode === "password" ? (
            <button className="nav logout" onClick={logout}>
              <LogOut size={15} />
              <span>Выйти</span>
            </button>
          ) : (
            <a href="/signout-with-chatgpt?return_to=%2F" target="_top">
              Выйти ↗
            </a>
          )}
        </div>
      </aside>
      <div className="shell">
        <header>
          <div>
            Рабочее пространство <span>/</span>{" "}
            <strong>
              {nav === "work"
                ? "Обработка данных"
                : nav === "history"
                  ? "История и версии"
                  : "Правила и безопасность"}
            </strong>
          </div>
          {connectionUI}
        </header>
        <main>
          {error && !modal && (
            <div className="error" role="alert">
              <AlertTriangle size={16} />
              {error}
              <button onClick={() => setError("")} aria-label="Закрыть ошибку">
                <X size={15} />
              </button>
            </div>
          )}
          {notice && (
            <div className="notice" role="status">
              <CheckCircle2 size={15} />
              {notice}
              <button
                onClick={() => setNotice("")}
                aria-label="Закрыть уведомление"
              >
                <X size={15} />
              </button>
            </div>
          )}
          {nav === "work" && (
            <>
              <div className="title-row">
                <div>
                  <div className="eyebrow">
                    ТОЧНЫЕ ДАННЫЕ. ПОНЯТНЫЕ РЕШЕНИЯ.
                  </div>
                  <h1>
                    Порядок в каждом товаре<span>.</span>
                  </h1>
                  <p className="subtitle">
                    Загрузите каталог, опишите задачу и подтвердите изменения
                    перед применением.
                  </p>
                </div>
                <button
                  className="button subtle"
                  disabled={busy || !!job}
                  onClick={sample}
                >
                  Открыть пример <ArrowRight size={13} />
                </button>
              </div>
              <div className="steps">
                <div className="current">
                  <b>1</b> Данные и задача
                </div>
                <span />
                <div className={modal?.type === "proposal" ? "current" : ""}>
                  <b>2</b> Проверка изменений
                </div>
                <span />
                <div>
                  <b>3</b> Готовый файл
                </div>
                <small>Каждое изменение требует подтверждения</small>
              </div>
              <div className="top-grid">
                <section className="panel upload-panel">
                  <div className="panel-heading">
                    <h2>
                      <span className="number">01</span> Ваши данные
                    </h2>
                    <span className="tag">CSV · XLS · XLSX · JSON</span>
                  </div>
                  <button
                    className="drop"
                    disabled={busy || !!job}
                    onClick={() => fileRef.current.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!busy && !job) sendFile(e.dataTransfer.files[0]);
                    }}
                  >
                    <span className="upload-icon">
                      <ArrowUpFromLine size={23} />
                    </span>
                    <strong>
                      {busy
                        ? "Обработка…"
                        : data
                          ? data.dataset.title
                          : "Перетащите таблицу сюда"}
                    </strong>
                    <p>
                      {data
                        ? `${data.total.toLocaleString("ru")} строк · ${data.headers.length} столбцов`
                        : "или выберите файл на компьютере"}
                    </p>
                    <small>До 5 МБ · до 20 000 строк · CSV в UTF-8</small>
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".csv,.json,.xls,.xlsx"
                    hidden
                    onChange={(e) => sendFile(e.target.files[0])}
                  />
                  <div className="privacy">
                    <ShieldCheck size={19} />
                    <p>
                      <strong>Есть личные или важные данные?</strong>
                      <br />
                      Файл загружается на ваш сервер. Не включайте веб-поиск для
                      конфиденциальных сведений. Доступ модели задаётся
                      отдельно.
                    </p>
                  </div>
                  <button
                    className="text-button"
                    disabled={!data || busy}
                    onClick={openPolicy}
                  >
                    <SlidersHorizontal size={13} /> Настройки доступа{" "}
                    <ArrowRight size={12} />
                  </button>
                </section>
                <section className="panel task-panel">
                  <div className="panel-heading">
                    <h2>
                      <span className="number">02</span> Что нужно сделать?
                    </h2>
                    <div className="segmented">
                      <button
                        className={mode === "actions" ? "selected" : ""}
                        onClick={() => setMode("actions")}
                      >
                        Действия
                      </button>
                      <button
                        className={mode === "chat" ? "selected" : ""}
                        onClick={() => setMode("chat")}
                      >
                        <MessageSquare size={12} /> Чат
                      </button>
                    </div>
                  </div>
                  {mode === "actions" ? (
                    <>
                      <div className="chips">
                        {Object.entries(labels).map(([a, label]) => {
                          const Icon = icons[a];
                          return (
                            <button
                              key={a}
                              className={
                                "chip " + (action === a ? "selected" : "")
                              }
                              disabled={busy}
                              onClick={() => setAction(a)}
                            >
                              <Icon size={12} />
                              {label}
                            </button>
                          );
                        })}
                      </div>
                      {data ? (
                        <div className="action-body">
                          <div className="task-fields">
                            {!["append", "add_column"].includes(action) && (
                              <label>
                                {action === "update"
                                  ? "Изменить столбец"
                                  : action === "verify"
                                    ? "Записать в столбец"
                                    : "Столбец"}
                                <select
                                  value={column}
                                  onChange={(e) => setColumn(e.target.value)}
                                >
                                  {data.headers.map((h) => (
                                    <option key={h}>{h}</option>
                                  ))}
                                </select>
                              </label>
                            )}
                            {action === "sort" && (
                              <>
                                <label>
                                  Порядок
                                  <select
                                    value={direction}
                                    onChange={(e) =>
                                      setDirection(e.target.value)
                                    }
                                  >
                                    <option value="asc">По возрастанию</option>
                                    <option value="desc">По убыванию</option>
                                  </select>
                                </label>
                                <label>
                                  Тип
                                  <select
                                    value={numeric ? "number" : "text"}
                                    onChange={(e) =>
                                      setNumeric(e.target.value === "number")
                                    }
                                  >
                                    <option value="text">
                                      Текст / артикулы
                                    </option>
                                    <option value="number">Числа</option>
                                  </select>
                                </label>
                              </>
                            )}
                            {action === "filter" && (
                              <>
                                <label>
                                  Условие
                                  <select
                                    value={filterMode}
                                    onChange={(e) =>
                                      setFilterMode(e.target.value)
                                    }
                                  >
                                    <option value="contains">Содержит</option>
                                    <option value="equals">Равно точно</option>
                                    <option value="gte">Число ≥</option>
                                    <option value="lte">Число ≤</option>
                                  </select>
                                </label>
                                <label>
                                  Значение
                                  <input
                                    value={value}
                                    onChange={(e) => setValue(e.target.value)}
                                    maxLength={4096}
                                  />
                                </label>
                              </>
                            )}
                            {action === "update" && (
                              <>
                                <label>
                                  Где столбец
                                  <select
                                    value={keyColumn}
                                    onChange={(e) =>
                                      setKeyColumn(e.target.value)
                                    }
                                  >
                                    {data.headers.map((h) => (
                                      <option key={h}>{h}</option>
                                    ))}
                                  </select>
                                </label>
                                <label>
                                  Равен точно
                                  <input
                                    value={match}
                                    onChange={(e) => setMatch(e.target.value)}
                                    maxLength={4096}
                                  />
                                </label>
                                <label>
                                  Новое значение
                                  <input
                                    value={value}
                                    onChange={(e) => setValue(e.target.value)}
                                    maxLength={4096}
                                  />
                                </label>
                              </>
                            )}
                            {action === "add_column" && (
                              <>
                                <label>
                                  Новый столбец
                                  <input
                                    value={newName}
                                    onChange={(e) => setNewName(e.target.value)}
                                    maxLength={128}
                                  />
                                </label>
                                <label>
                                  Значение для всех строк
                                  <input
                                    value={value}
                                    onChange={(e) => setValue(e.target.value)}
                                    maxLength={4096}
                                  />
                                </label>
                              </>
                            )}
                            {action === "append" &&
                              data.headers.map((h) => (
                                <label key={h}>
                                  {h}
                                  <input
                                    value={newValues[h] || ""}
                                    onChange={(e) =>
                                      setNewValues((v) => ({
                                        ...v,
                                        [h]: e.target.value,
                                      }))
                                    }
                                    maxLength={4096}
                                  />
                                </label>
                              ))}
                            {action === "verify" && (
                              <>
                                <label>
                                  Строка №
                                  <input
                                    type="number"
                                    min={1}
                                    max={data.total}
                                    value={rowNumber}
                                    onChange={(e) =>
                                      setRowNumber(e.target.value)
                                    }
                                  />
                                </label>
                                <label>
                                  Партномер
                                  <select
                                    value={keyColumn}
                                    onChange={(e) =>
                                      setKeyColumn(e.target.value)
                                    }
                                  >
                                    {data.headers.map((h) => (
                                      <option key={h}>{h}</option>
                                    ))}
                                  </select>
                                </label>
                                <label>
                                  Бренд
                                  <select
                                    value={brandColumn}
                                    onChange={(e) =>
                                      setBrandColumn(e.target.value)
                                    }
                                  >
                                    <option value="">Не передавать</option>
                                    {data.headers.map((h) => (
                                      <option key={h}>{h}</option>
                                    ))}
                                  </select>
                                </label>
                                <label>
                                  Характеристика
                                  <input
                                    value={characteristic}
                                    onChange={(e) =>
                                      setCharacteristic(e.target.value)
                                    }
                                    maxLength={60}
                                  />
                                </label>
                              </>
                            )}
                          </div>
                          <p className="field-help">
                            {action === "update"
                              ? "Пустое новое значение очистит выбранные ячейки. Перед применением будет показано точное число изменений."
                              : action === "deduplicate"
                                ? "Сохранится первая строка для каждого значения выбранного столбца."
                                : action === "normalize"
                                  ? "Удаление пробелов по краям и объединение повторяющихся пробелов."
                                  : action === "verify"
                                    ? "Поиск по одной строке, только по разрешённым полям. Используются поисковые выдержки; конфликтующие данные не подменяются."
                                    : "Все действия выполняются сервером над выбранной версией таблицы."}
                          </p>
                        </div>
                      ) : (
                        <div className="empty-task">
                          <Table2 size={25} />
                          <p>
                            Загрузите таблицу, чтобы выбрать столбцы и
                            параметры.
                          </p>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="chat-note">
                        Qwen на вашем ПК · сервер проверяет каждое действие
                      </div>
                      <div className="messages" aria-live="polite">
                        <p className="bot">
                          Помогу уточнить задачу с таблицей и составить план.
                          Пример: «Измени диаметр на 300, где партномер равен
                          00123».
                        </p>
                        {messages.map((m, i) => (
                          <p
                            key={i}
                            className={m.role === "user" ? "user" : "bot"}
                          >
                            {m.text}
                          </p>
                        ))}
                        {job && (
                          <p className="bot">
                            <LoaderCircle size={13} className="spin" />{" "}
                            {jobState === "leased"
                              ? "Модель обрабатывает запрос…"
                              : "Задание ожидает подключения агента на ПК…"}
                          </p>
                        )}
                      </div>
                      <form className="chat-form" onSubmit={sendChat}>
                        <textarea
                          aria-label="Запрос к модели"
                          value={prompt}
                          onChange={(e) => setPrompt(e.target.value)}
                          maxLength={4000}
                          placeholder="Опишите задачу с таблицей…"
                          disabled={!data || !!job}
                        />
                        <button
                          className="button primary"
                          disabled={
                            busy || !data || !!job || !isHead || !prompt.trim()
                          }
                          aria-label="Отправить запрос"
                        >
                          <ArrowRight size={16} />
                        </button>
                      </form>
                      {job && (
                        <button
                          className="text-button"
                          onClick={() =>
                            attempt(async () => {
                              await api("/jobs/" + job + "/cancel", {
                                method: "POST",
                                json: {},
                              });
                              setJob(null);
                            })
                          }
                        >
                          Отменить ожидание
                        </button>
                      )}
                    </>
                  )}
                  <div className="web-row">
                    <div>
                      <strong>
                        <Search size={13} /> Веб-поиск
                      </strong>
                      <small>
                        {data?.dataset.policy.internet_allowed
                          ? "Разрешён только для выбранных полей"
                          : "Выключен · данные не уходят в поиск"}
                      </small>
                    </div>
                    <button
                      className={
                        "switch " +
                        (data?.dataset.policy.internet_allowed ? "on" : "")
                      }
                      role="switch"
                      aria-label="Настроить веб-поиск"
                      aria-checked={!!data?.dataset.policy.internet_allowed}
                      disabled={!data || busy}
                      onClick={openPolicy}
                    >
                      <span />
                    </button>
                  </div>
                </section>
              </div>
              <div className="runbar">
                <div>
                  <span className="mini-icon">
                    <ShieldCheck size={17} />
                  </span>
                  <div>
                    <strong>
                      {data
                        ? isHead
                          ? "Рабочая версия таблицы"
                          : "Просмотр предыдущей версии"
                        : "Готово к загрузке"}
                    </strong>
                    <small>
                      {isHead
                        ? "Оригинал и предыдущие версии сохраняются"
                        : "Из старой версии можно выгрузить данные или восстановить её"}
                    </small>
                  </div>
                </div>
                <button
                  className="button primary"
                  disabled={!data || busy || !!job || !isHead}
                  onClick={preview}
                >
                  {busy ? (
                    <LoaderCircle size={15} className="spin" />
                  ) : (
                    "Создать предпросмотр"
                  )}
                  <ArrowRight size={15} />
                </button>
              </div>
              <section className="panel data-panel">
                <div className="table-head">
                  <div>
                    <h2>
                      Предпросмотр данных{" "}
                      <span className="tag">
                        {data?.total.toLocaleString("ru") || 0} строк
                      </span>
                    </h2>
                    <p>
                      {data
                        ? `${data.dataset.title} · ${data.summary}`
                        : "Таблицы сохраняются на сервере и доступны после повторного входа."}
                    </p>
                  </div>
                  <div className="table-tools">
                    {data && (
                      <select
                        aria-label="Версия таблицы"
                        value={data.version}
                        onChange={(e) => {
                          setVersion(e.target.value);
                          setPage(0);
                        }}
                      >
                        {versions.map((v, i) => (
                          <option key={v.id} value={v.id}>
                            {v.id === data.dataset.head
                              ? "Текущая"
                              : v.summary === "Исходный файл"
                                ? "Оригинал"
                                : `Версия ${versions.length - i}`}{" "}
                            · {v.row_count} строк
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      className="button"
                      disabled={!data || busy}
                      onClick={() => setModal({ type: "export" })}
                    >
                      <ArrowDownToLine size={14} /> Выгрузить
                    </button>
                  </div>
                </div>
                <div className="table-scroll">
                  {data ? (
                    <table>
                      <thead>
                        <tr>
                          <th>№</th>
                          {data.headers.map((h) => (
                            <th key={h}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {data.rows.map((row, i) => (
                          <tr key={i}>
                            <td>{page * 25 + i + 1}</td>
                            {row.map((v, j) => (
                              <td key={j} title={v}>
                                {v}
                              </td>
                            ))}
                          </tr>
                        ))}
                        {!data.rows.length && (
                          <tr>
                            <td colSpan={data.headers.length + 1}>
                              В этой версии нет строк.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  ) : (
                    <div className="empty-table">
                      <Database size={32} />
                      <h3>Здесь появится ваша таблица</h3>
                      <p>Загрузите файл или откройте пример каталога.</p>
                    </div>
                  )}
                </div>
                <div className="table-footer">
                  <span>
                    {data
                      ? `${data.total ? Math.min(page * 25 + 1, data.total) : 0}–${Math.min((page + 1) * 25, data.total)} из ${data.total} строк · ${data.headers.length} столбцов`
                      : "Нет загруженных данных"}
                  </span>
                  <span>
                    <ShieldCheck size={12} /> Доступ только владельцу
                  </span>
                  <div>
                    <button
                      aria-label="Предыдущая страница"
                      disabled={!data || page === 0}
                      onClick={() => setPage((p) => p - 1)}
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <span>
                      {page + 1} /{" "}
                      {data ? Math.max(1, Math.ceil(data.total / 25)) : 1}
                    </span>
                    <button
                      aria-label="Следующая страница"
                      disabled={!data || (page + 1) * 25 >= data.total}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              </section>
              <footer>
                <span>
                  <ShieldCheck size={12} /> Изменения применяются только после
                  подтверждения.
                </span>
                <span>
                  DataLens <b>WORKSPACE / 01</b>
                </span>
              </footer>
            </>
          )}
          {nav === "history" && (
            <>
              <div className="eyebrow">ПРОЗРАЧНОСТЬ ОБРАБОТКИ</div>
              <h1>
                История и версии<span>.</span>
              </h1>
              <p className="subtitle">
                {data?.dataset.title || "Сначала загрузите таблицу"}. Журнал не
                содержит значений ячеек и текста запросов.
              </p>
              <div className="history-grid">
                <section className="panel">
                  <h2>Версии таблицы</h2>
                  {versions.map((v) => (
                    <div className="version-item" key={v.id}>
                      <div>
                        <strong>{v.summary}</strong>
                        <small>
                          {new Date(v.created_at).toLocaleString("ru-RU")} ·{" "}
                          {v.row_count} строк
                        </small>
                      </div>
                      <button
                        className="button"
                        disabled={busy || v.id === data?.dataset.head}
                        onClick={() =>
                          attempt(async () => {
                            const r = await api(
                              `/datasets/${datasetId}/restore`,
                              {
                                method: "POST",
                                json: {
                                  base_version: data.dataset.head,
                                  version: v.id,
                                },
                              },
                            );
                            setModal({ type: "proposal", proposal: r });
                          })
                        }
                      >
                        Восстановить
                      </button>
                    </div>
                  ))}
                </section>
                <section className="panel">
                  <h2>Операции</h2>
                  {historyBusy ? (
                    "Загрузка…"
                  ) : events.length ? (
                    events.map((e, i) => (
                      <div className="version-item" key={i}>
                        <span>{e.operation}</span>
                        <small>
                          {new Date(e.created_at).toLocaleString("ru-RU")}
                        </small>
                      </div>
                    ))
                  ) : (
                    <p className="subtitle">Операций пока нет</p>
                  )}
                </section>
              </div>
            </>
          )}
          {nav === "rules" && (
            <>
              <div className="eyebrow">ГРАНИЦЫ ДОВЕРИЯ</div>
              <h1>
                Данные под контролем<span>.</span>
              </h1>
              <div className="rule-grid">
                {[
                  [
                    "Разделение доступа",
                    "Сервер хранит таблицы. Модель на вашем ПК получает схему и ваш запрос только после отдельного разрешения. Интернет-поиск включается независимо.",
                  ],
                  [
                    "Обязательное подтверждение",
                    "Модель не может применить изменения. Предпросмотр привязан к версии таблицы и разрешениям, действует 15 минут. Подтверждение нельзя использовать для другого плана.",
                  ],
                  [
                    "Проверка источников",
                    "Точные числовые совпадения в выдержках минимум двух разных доменов показываются как предложение. Независимость каталогов и модификация требуют проверки. Несогласованные значения не усредняются.",
                  ],
                  [
                    "Без выполнения кода",
                    "Файлы, запросы и ответы модели не исполняются как SQL, Python, shell или JavaScript. Формулы Excel не пересчитываются и не сохраняются в выгрузке как формулы.",
                  ],
                  [
                    "Ограничения файлов",
                    "До 5 МБ загрузки, 16 МБ после распаковки, 20 000 строк, 100 столбцов и 200 000 ячеек. Макросы, вложенные объекты, внешние связи и XML-сущности отклоняются.",
                  ],
                  [
                    "Доступность и хранение",
                    "Состояние сервера проверяется каждые 10 секунд. При отключённом ПК ручные операции остаются доступны. Временные загрузки и предпросмотры истекают через 15 минут; очистка выполняется при входе.",
                  ],
                ].map(([h, p]) => (
                  <article className="panel" key={h}>
                    <ShieldCheck size={20} />
                    <h2>{h}</h2>
                    <p>{p}</p>
                  </article>
                ))}
              </div>
            </>
          )}
        </main>
      </div>
      {modal && (
        <Modal
          title={
            modal.type === "upload"
              ? "Загрузка таблицы"
              : modal.type === "proposal"
                ? "Подтвердите изменение данных"
                : modal.type === "policy"
                  ? "Доступ к данным"
                  : modal.type === "export"
                    ? "Выгрузить таблицу"
                    : "Результаты поиска"
          }
          busy={busy}
          onClose={() => !busy && setModal(null)}
          actions={
            <>
              <button
                className="button"
                disabled={busy}
                onClick={() => setModal(null)}
              >
                Отмена
              </button>
              {modal.type === "upload" && (
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={importUpload}
                >
                  Загрузить выбранный лист
                </button>
              )}
              {modal.type === "proposal" && (
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={confirm}
                >
                  Подтвердить и применить
                </button>
              )}
              {modal.type === "policy" && (
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={savePolicy}
                >
                  Подтвердить настройки
                </button>
              )}
            </>
          }
        >
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {modal.type === "upload" && upload && (
            <>
              <p>
                <strong>{upload.name}</strong>
              </p>
              <label>
                Выберите лист
                <select
                  value={sheet}
                  onChange={(e) => setSheet(e.target.value)}
                >
                  {upload.sheets.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name}
                      {s.hidden ? " · скрытый" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className="warning">
                <ShieldCheck size={18} />
                <p>{upload.warning}</p>
              </div>
              <p>
                Первая непустая строка — заголовок. Формулы не выполняются;
                используются сохранённые результаты. Оформление и объединение
                ячеек не переносятся.
              </p>
            </>
          )}
          {modal.type === "proposal" && (
            <>
              <p>
                Это действие создаст новую версию.{" "}
                <strong>Без вашего подтверждения ничего не изменится.</strong>
              </p>
              <div className="diff-stats">
                <span>
                  <b>{modal.proposal.diff.changed_cells}</b> ячеек изменится
                </span>
                <span>
                  <b>{modal.proposal.diff.added}</b> строк добавится
                </span>
                <span>
                  <b>{modal.proposal.diff.removed}</b> строк удалится
                </span>
                <span>
                  <b>{modal.proposal.diff.moved}</b> строк переместится
                </span>
              </div>
              {modal.proposal.diff.added_columns.length > 0 && (
                <p>
                  Новые столбцы:{" "}
                  <strong>
                    {modal.proposal.diff.added_columns.join(", ")}
                  </strong>
                </p>
              )}
              <div className="diff-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Строка / столбец</th>
                      <th>Было</th>
                      <th>Станет</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modal.proposal.diff.samples.map((s, i) => (
                      <tr key={i}>
                        <td>
                          {s.row}
                          {s.column ? " / " + s.column : " · новая"}
                        </td>
                        <td>
                          {s.kind === "added"
                            ? "—"
                            : (s.before ?? "Новый столбец")}
                        </td>
                        <td>
                          {s.kind === "added"
                            ? s.values.join(" · ")
                            : s.after || "∅ пусто"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                Показаны первые 12 изменений. Строк:{" "}
                {modal.proposal.diff.rows_before} →{" "}
                {modal.proposal.diff.rows_after}.
              </p>
              <details>
                <summary>Полный план операции</summary>
                <pre>{JSON.stringify(modal.proposal.plan, null, 2)}</pre>
              </details>
              <details>
                <summary>Первые строки результата</summary>
                <div className="diff-scroll">
                  <table>
                    <thead>
                      <tr>
                        {modal.proposal.preview.headers.map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {modal.proposal.preview.rows.map((r, i) => (
                        <tr key={i}>
                          {r.map((v, j) => (
                            <td key={j}>{v}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
              {modal.evidence && <Evidence evidence={modal.evidence} />}
            </>
          )}
          {modal.type === "policy" && policy && (
            <>
              <div className="warning">
                <AlertTriangle size={19} />
                <p>
                  Личные и важные данные не следует передавать в веб-поиск.
                  Модель на вашем ПК и поисковый сервис имеют отдельные
                  разрешения.
                </p>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={policy.model_allowed}
                  onChange={(e) =>
                    setPolicy((p) => ({
                      ...p,
                      model_allowed: e.target.checked,
                    }))
                  }
                />{" "}
                Разрешить модели на моём ПК получать названия столбцов и текст
                моего запроса
              </label>
              <small className="field-help">
                Строки таблицы для составления плана не передаются. Сервер
                должен быть соединён с вашим агентом.
              </small>
              <label className="check">
                <input
                  type="checkbox"
                  disabled={!me.features.search}
                  checked={policy.internet_allowed}
                  onChange={(e) =>
                    setPolicy((p) => ({
                      ...p,
                      internet_allowed: e.target.checked,
                    }))
                  }
                />{" "}
                Разрешить веб-поиск
              </label>
              {!me.features.search && (
                <p className="field-help">
                  Поиск отключён администратором или не настроен ключ API.
                </p>
              )}
              <p>Поля, которые можно передавать поисковому сервису:</p>
              <div className="policy-columns">
                {data.headers.map((h) => (
                  <label className="check" key={h}>
                    <input
                      type="checkbox"
                      checked={policy.search_columns.includes(h)}
                      onChange={(e) =>
                        setPolicy((p) => ({
                          ...p,
                          search_columns: e.target.checked
                            ? [...p.search_columns, h]
                            : p.search_columns.filter((x) => x !== h),
                        }))
                      }
                    />
                    {h}
                  </label>
                ))}
              </div>
              <p>
                Изменение настроек отменит ожидающие задания и сделает старые
                подтверждения недействительными.
              </p>
            </>
          )}
          {modal.type === "export" && (
            <>
              <p>
                Будет выгружена выбранная версия таблицы целиком: {data.total}{" "}
                строк. Форматирование исходной книги не сохраняется.
              </p>
              <div className="export-formats">
                {["xlsx", "csv", "json"].map((f) => (
                  <a
                    key={f}
                    className="button"
                    href={`/api/datasets/${datasetId}/export?version=${data.version}&format=${f}`}
                    download
                    onClick={() => setNotice("Файл подготовлен к скачиванию")}
                  >
                    <ArrowDownToLine size={15} />
                    {f.toUpperCase()}
                  </a>
                ))}
              </div>
              <p>
                CSV: UTF-8, разделитель «;», формулоподобные значения защищены
                апострофом. XLSX: ячейки записываются как текст. JSON сохраняет
                значения без префикса.
              </p>
            </>
          )}
          {modal.type === "evidence" && (
            <>
              <p>
                Не найдено достаточного согласия. Значения таблицы не изменены.
              </p>
              <Evidence evidence={modal.evidence} />
            </>
          )}
        </Modal>
      )}
    </>
  );
}
function Evidence({ evidence }) {
  return (
    <section className="evidence">
      <h3>Доказательства из поиска</h3>
      <p>{evidence.warning}</p>
      {evidence.sources.map((s, i) => (
        <article key={i}>
          <a href={s.url} target="_blank" rel="noopener noreferrer">
            {s.domain} ↗
          </a>
          <p>{s.quote}</p>
          <small>
            {s.value} {s.unit} · поисковая выдержка
          </small>
        </article>
      ))}
    </section>
  );
}
createRoot(document.getElementById("root")).render(<App />);

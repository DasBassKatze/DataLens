import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../server/node.mjs";
import { readBytes } from "../server/security.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const state = join(project, ".data", "local-test");
const windows = process.platform === "win32";
const ollamaUrl = "http://127.0.0.1:11434";
const defaultModel = "qwen3.5:9b-q4_K_M";

async function createSecret(filename, bytes, encoding) {
  const path = join(state, filename);
  try {
    await writeFile(path, randomBytes(bytes).toString(encoding) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  return path;
}

function findPython() {
  const commands = windows
    ? [["py.exe", "-3"], ["python.exe"]]
    : [["python3"], ["python"]];
  for (const [command, ...args] of commands) {
    const result = spawnSync(
      command,
      [
        ...args,
        "-I",
        "-X",
        "utf8",
        "-c",
        "import sys; sys.exit(1) if sys.version_info < (3, 10) else print(sys.executable)",
      ],
      {
        encoding: "utf8",
        timeout: 4000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
  }
  return null;
}

async function getLocalModel() {
  if (!process.argv.includes("--ai")) return null;
  const model = process.env.DATALENS_TEST_MODEL || defaultModel;
  if (!/^[a-zA-Z0-9_.:/-]{1,100}$/.test(model) || /cloud/i.test(model)) {
    console.warn("Укажите локальную модель в DATALENS_TEST_MODEL. Чат отключён.");
    return null;
  }
  let tags;
  try {
    const response = await fetch(ollamaUrl + "/api/tags", {
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw Error("Ollama API is unavailable");
    tags = JSON.parse(new TextDecoder().decode(await readBytes(response, 256 * 1024)));
    if (!Array.isArray(tags.models)) throw Error("Invalid Ollama model list");
  } catch {
    console.warn("Ollama недоступна на " + ollamaUrl + ". Запустите Ollama и повторите запуск в режиме 2.");
    return null;
  }

  const installed = tags.models.some((item) => {
    const name = item?.model || item?.name;
    return name === model || (!model.includes(":") && name === model + ":latest");
  });
  if (!installed) {
    console.warn("Модель не найдена. Загрузите её командой ollama pull " + model);
    return null;
  }

  const python = findPython();
  if (!python) {
    console.warn("Для чата установите Python 3.10 или новее и повторите запуск в режиме 2.");
    return null;
  }
  return { model, python };
}

function openBrowser(url) {
  if (!windows || process.env.DATALENS_TEST_NO_BROWSER === "1") return;
  const browser = spawn(
    process.env.ComSpec || "cmd.exe",
    ["/d", "/c", "start", '""', url],
    { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true },
  );
  browser.on("error", () => console.log("Откройте адрес в браузере вручную."));
  browser.unref();
}

async function main() {
  const port = Number(process.env.DATALENS_TEST_PORT || "8080");
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("DATALENS_TEST_PORT должен быть целым числом от 1024 до 65535.");

  const origin = "http://127.0.0.1:" + port;
  const localModel = await getLocalModel();
  await mkdir(state, { recursive: true, mode: 0o700 });
  const database = join(state, "datalens.sqlite");
  const passwordPath = join(state, "admin_password.txt");
  try {
    await access(passwordPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    try {
      await access(database);
      throw Error("Файл пароля отсутствует. Восстановите " + passwordPath + " для существующей базы.");
    } catch (databaseError) {
      if (databaseError.code !== "ENOENT") throw databaseError;
    }
    await createSecret("admin_password.txt", 24, "base64url");
  }

  const agentToken = localModel
    ? await createSecret("agent_token.txt", 32, "hex")
    : undefined;
  const app = await createServer({
    APP_ORIGIN: origin,
    DATA_DIR: state,
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD_FILE: passwordPath,
    AGENT_TOKEN_FILE: agentToken,
    WEB_SEARCH_ENABLED: "false",
  });

  try {
    const listening = once(app.server, "listening");
    app.server.listen(port, "127.0.0.1");
    await listening;
  } catch (error) {
    await app.close();
    if (error.code === "EADDRINUSE") {
      throw Error("Порт " + port + " уже занят. Остановите предыдущий тест или выберите другой DATALENS_TEST_PORT.");
    }
    throw error;
  }

  console.log("\nDataLens запущен: " + origin + "/");
  console.log("Логин: admin");
  console.log("Пароль: " + passwordPath);
  console.log("Для остановки нажмите Ctrl+C.\n");

  let agent;
  if (localModel) {
    agent = spawn(
      localModel.python,
      [
        "-I",
        "-X",
        "utf8",
        "-u",
        join(project, "agent", "agent.py"),
        "--server",
        origin,
        "--ollama",
        ollamaUrl,
        "--model",
        localModel.model,
      ],
      {
        env: { ...process.env, AGENT_TOKEN: "", AGENT_TOKEN_FILE: agentToken },
        stdio: "inherit",
        windowsHide: true,
      },
    );
    console.log("Подключаю агент к модели " + localModel.model + ".");
    agent.on("error", () => console.warn("Не удалось запустить агент. Таблицы доступны."));
    agent.on("exit", (code) => {
      if (code !== 0 && code !== null)
        console.warn("Агент завершился с кодом " + code + ". Таблицы доступны.");
    });
  }

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    if (agent && agent.exitCode === null && agent.signalCode === null) agent.kill();
    await app.close();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  openBrowser(origin + "/");
}

main().catch((error) => {
  console.error("Ошибка локального запуска DataLens: " + error.message);
  process.exitCode = 1;
});

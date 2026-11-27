import { Worker } from "node:worker_threads";
import { AppError } from "./security.mjs";
let running = 0;
export function parseIsolated(task, input) {
  if (running >= 2)
    return Promise.reject(
      new AppError(
        503,
        "parser_busy",
        "Обрабатываются другие файлы. Повторите позже",
      ),
    );
  running++;
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./parse-worker.mjs", import.meta.url), {
      workerData: { task, input },
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 16,
        stackSizeMb: 4,
      },
    });
    let done = false;
    const finish = (error, result) => {
      if (done) return;
      done = true;
      running--;
      clearTimeout(timer);
      worker.terminate();
      error ? reject(error) : resolve(result);
    };
    const timer = setTimeout(
      () =>
        finish(
          new AppError(
            413,
            "parser_timeout",
            "Файл слишком сложный для обработки. Пересохраните нужный лист в CSV.",
          ),
        ),
      10000,
    );
    worker.once("message", (m) =>
      m.error
        ? finish(new AppError(m.error.status, m.error.code, m.error.message))
        : finish(null, m.result),
    );
    worker.once("error", () =>
      finish(
        new AppError(
          400,
          "parser_failed",
          "Не удалось обработать файл в безопасных пределах памяти",
        ),
      ),
    );
    worker.once("exit", (code) => {
      if (!done)
        finish(new AppError(400, "parser_failed", "Обработка файла прервана"));
    });
  });
}

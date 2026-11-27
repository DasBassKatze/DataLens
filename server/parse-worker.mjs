import { parentPort, workerData } from "node:worker_threads";
import { inspectFile, importSheet, exportTable } from "./tabular.mjs";
console.log = console.info = console.warn = console.error = () => {};
globalThis.fetch = () => {
  throw Error("Parser network access is disabled");
};
try {
  const { task, input } = workerData;
  const result =
    task === "inspect"
      ? inspectFile(input.bytes, input.name)
      : task === "import"
        ? importSheet(input.bytes, input.kind, input.sheet)
        : task === "export"
          ? exportTable(input.table, input.format)
          : null;
  if (result === null) throw Error("Unknown parser task");
  parentPort.postMessage({ result });
} catch (e) {
  parentPort.postMessage({
    error: {
      status: e.status || 400,
      code: e.code || "parser_error",
      message: e.status ? e.message : "Не удалось обработать файл",
    },
  });
}

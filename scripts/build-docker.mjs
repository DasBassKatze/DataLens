import { build } from "esbuild";
import { mkdir, copyFile, writeFile } from "node:fs/promises";
await mkdir("web-dist/assets", { recursive: true });
await build({
  entryPoints: ["frontend/main.jsx"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  outfile: "web-dist/assets/app.js",
  legalComments: "eof",
  loader: { ".css": "css" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const html =
  '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DataLens — товарные таблицы</title><meta name="description" content="Обработка товарных таблиц с подтверждением изменений и локальной моделью"><link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>';
await writeFile("web-dist/index.html", html);
await mkdir("public/assets", { recursive: true });
await copyFile("web-dist/assets/app.js", "public/assets/app.js");
await copyFile("web-dist/assets/app.css", "public/assets/app.css");
await writeFile(
  "app/route.ts",
  `export const dynamic='force-dynamic'; export function GET(){return new Response(${JSON.stringify(html)},{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"}})}`,
);
console.log("Docker SPA and shared hosted assets built");

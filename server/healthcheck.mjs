import http from "node:http";
const req = http.get(
  "http://127.0.0.1:8080/api/health",
  {
    headers: {
      Host: new URL(process.env.APP_ORIGIN || "http://localhost:8080").host,
    },
    timeout: 4000,
  },
  (res) => {
    res.resume();
    process.exitCode = res.statusCode === 200 ? 0 : 1;
  },
);
req.on("error", () => (process.exitCode = 1));
req.on("timeout", () => {
  req.destroy();
  process.exitCode = 1;
});

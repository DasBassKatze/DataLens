import { env } from "cloudflare:workers";
import { handleAPI as handle } from "../server/api.mjs";
import { D1Store, R2Blobs } from "../server/storage-cloud.mjs";
export async function handleAPI(request: Request) {
  if (!env.DB || !env.BUCKET)
    return Response.json(
      {
        error: {
          code: "storage_not_configured",
          message: "Серверное хранилище не настроено",
        },
      },
      { status: 503 },
    );
  const id = request.headers.get("oai-authenticated-user-id");
  return handle(request, {
    store: new D1Store(env.DB),
    blobs: new R2Blobs(env.BUCKET),
    user: id ? { id, name: "Моё пространство" } : null,
    origin: new URL(request.url).origin,
    env,
    authMode: "platform",
  });
}

// Local Node HTTP server with the Worker's API routes (/v0/*, /mcp), reading the repo's data files:
// `pnpm watershed-api dev:node` → http://localhost:5175 (`dev` runs the Worker itself in workerd).
import http from "node:http";
import { sharedService } from "../src/load";
import { handleMcp } from "../src/mcp";
import { toNodeHandler } from "../src/node";
import { handleRest } from "../src/rest";

const port = Number(process.env.PORT ?? 5175);

const handler = toNodeHandler(async (request) => {
  const { pathname } = new URL(request.url);
  const service = sharedService();
  if (pathname === "/mcp") return handleMcp(request, service);
  if (pathname === "/v0" || pathname.startsWith("/v0/"))
    return handleRest(request, service);
  return new Response("not found", { status: 404 });
});

http
  .createServer(handler)
  .listen(port, () =>
    console.log(
      `http://localhost:${port}/v0/meta  http://localhost:${port}/mcp`,
    ),
  );

// Local server with the Vercel routes: `pnpm toban-bridge dev` → http://localhost:5177/connect
// Settings come from the environment (see .env.example); /api/sync needs
// `Authorization: Bearer $CRON_SECRET`.
import http from "node:http";
import { handle } from "../src/http";
import { toNodeHandler } from "../src/node";

const port = Number(process.env.PORT ?? 5177);
http
  .createServer(toNodeHandler((request) => handle(request, process.env)))
  .listen(port, () => console.log(`http://localhost:${port}/connect`));

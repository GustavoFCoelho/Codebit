import { createServer } from "node:http";
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const server = createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${arg("--api-key")}`) {
    res.writeHead(401);
    res.end();
    return;
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ status: "ok" }));
});
server.listen(Number(arg("--port")), "127.0.0.1");
